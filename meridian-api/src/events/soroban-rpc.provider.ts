import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { rpc, scValToNative, xdr } from '@stellar/stellar-sdk';

import { ContractEvent, RpcProvider } from './events.service';

/** Upper bound on pages fetched per poll so a runaway cursor cannot loop. */
const MAX_EVENT_PAGES = 50;
/** Page size requested from the RPC server. */
const EVENT_PAGE_SIZE = 100;

export interface RawSorobanEvent {
  ledger?: number;
  txHash?: string;
  contractId?: { toString(): string } | string;
  topic?: xdr.ScVal[];
  value?: xdr.ScVal;
}

/**
 * Soroban RPC implementation of {@link RpcProvider} (issue #1866).
 *
 * Configured via `SOROBAN_RPC_URL`, `EVENT_CONTRACT_IDS` (comma separated
 * filters) and the shared event poll interval. Events are fetched page by page
 * between the requested ledgers and mapped to the service's `ContractEvent`.
 */
@Injectable()
export class SorobanRpcProvider implements RpcProvider {
  private readonly logger = new Logger(SorobanRpcProvider.name);
  private readonly server: rpc.Server;
  private readonly contractIds: string[];

  constructor(
    configService: ConfigService,
    serverFactory: (url: string) => rpc.Server = (url) => new rpc.Server(url),
  ) {
    const url =
      configService.get<string>('SOROBAN_RPC_URL') ||
      'https://soroban-testnet.stellar.org';
    this.server = serverFactory(url);
    this.contractIds = (configService.get<string>('EVENT_CONTRACT_IDS') ?? '')
      .split(',')
      .map((id) => id.trim())
      .filter((id) => id.length > 0);
  }

  async getLatestBlockNumber(): Promise<number> {
    const latest = await this.server.getLatestLedger();
    return latest.sequence;
  }

  async getEvents(fromBlock: number, toBlock: number): Promise<ContractEvent[]> {
    const events: ContractEvent[] = [];
    let cursor: string | undefined;
    let startLedger: number | undefined = fromBlock;

    for (let page = 0; page < MAX_EVENT_PAGES; page += 1) {
      // The SDK types the request as a union: cursor paging and startLedger
      // are mutually exclusive.
      const request: Parameters<typeof this.server.getEvents>[0] =
        cursor !== undefined
          ? { cursor, filters: this.filters(), limit: EVENT_PAGE_SIZE }
          : {
              startLedger: startLedger ?? fromBlock,
              endLedger: toBlock,
              filters: this.filters(),
              limit: EVENT_PAGE_SIZE,
            };
      const response = await this.server.getEvents(request);

      const pageEvents = (response.events ?? []) as unknown as RawSorobanEvent[];
      for (const raw of pageEvents) {
        if ((raw.ledger ?? 0) > toBlock) break;
        events.push(this.toContractEvent(raw));
      }

      const nextCursor = response.cursor;
      if (
        pageEvents.length === 0 ||
        nextCursor === undefined ||
        nextCursor === cursor
      ) {
        break;
      }
      cursor = nextCursor;
      startLedger = undefined;
    }

    return events;
  }

  private filters(): Array<{ type: 'contract'; contractIds?: string[] }> {
    return this.contractIds.length > 0
      ? [{ type: 'contract', contractIds: this.contractIds }]
      : [{ type: 'contract' }];
  }

  private toContractEvent(raw: RawSorobanEvent): ContractEvent {
    const topic = raw.topic ?? [];
    return {
      txHash: raw.txHash ?? '',
      contract: raw.contractId !== undefined ? String(raw.contractId) : '',
      action: topic.length > 0 ? this.scValToLabel(topic[0]) : 'unknown',
      blockNumber: raw.ledger ?? 0,
      data: this.decodeValue(raw.value),
    };
  }

  /** Best-effort human label for a topic value (usually a symbol). */
  private scValToLabel(value: xdr.ScVal): string {
    try {
      const native: unknown = scValToNative(value);
      return typeof native === 'string' ? native : String(native);
    } catch {
      return 'unknown';
    }
  }

  /** Best-effort JSON object for the event body; malformed values are logged and dropped. */
  private decodeValue(value?: xdr.ScVal): Record<string, unknown> | undefined {
    if (!value) return undefined;
    try {
      const native: unknown = scValToNative(value);
      if (native !== null && typeof native === 'object' && !Array.isArray(native)) {
        return native as Record<string, unknown>;
      }
      return { value: native };
    } catch (err) {
      this.logger.warn(
        `Could not decode Soroban event body: ${err instanceof Error ? err.message : String(err)}`,
      );
      return undefined;
    }
  }
}
