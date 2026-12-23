import { Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, Not, IsNull } from 'typeorm';
import { AuditLog, AuditAction } from '../audit/audit-log.entity';
import { LeaderboardEpoch } from './leaderboard-epoch.entity';
import { ContractEvent } from '../events/events.service';
import { CorrelationIdStore } from '../common/correlation/correlation-id.store';
import {
  LEADERBOARD_HASH_VERSION,
  canonicalLeaf,
  computeMerkleProof,
  computeMerkleRoot,
  verifyMerkleProof,
  type MerkleProofBundle,
} from './leaderboard-merkle';

export interface ContributionExtraction {
  address: string | null;
  xp: number;
}

interface RankingRow {
  address: string;
  totalXp: number;
  claimsSettled: number;
  valuationsProvided: number;
  governanceParticipations: number;
}

const EPOCH_START = new Date('2024-01-01T00:00:00Z').getTime();
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
const MAX_RANKING_LIMIT = 100;

function getEpochNumber(timestamp: number): number {
  return Math.floor((timestamp - EPOCH_START) / WEEK_MS) + 1;
}

@Injectable()
export class LeaderboardProofService {
  private readonly logger = new Logger(LeaderboardProofService.name);

  constructor(
    @InjectRepository(LeaderboardEpoch)
    private readonly epochRepo: Repository<LeaderboardEpoch>,
    @InjectRepository(AuditLog)
    private readonly auditRepo: Repository<AuditLog>,
    private readonly correlationIdStore: CorrelationIdStore,
  ) {}

  private logWithCorrelation(message: string, extra: Record<string, unknown> = {}): void {
    this.logger.log(
      JSON.stringify({
        msg: message,
        correlationId: this.correlationIdStore.get() ?? null,
        ...extra,
      }),
    );
  }

  async getOrCreateCurrentEpoch(): Promise<LeaderboardEpoch> {
    const latest = await this.epochRepo.findOne({
      order: { epoch: 'DESC' },
    });

    if (latest && !latest.endedAt) {
      return latest;
    }

    const epochNumber = latest ? latest.epoch + 1 : 1;
    const startedAt = new Date(EPOCH_START + (epochNumber - 1) * WEEK_MS);
    const endedAt = new Date(startedAt.getTime() + WEEK_MS);

    const epoch = this.epochRepo.create({
      epoch: epochNumber,
      merkleRoot: '',
      actionCount: 0,
      hashVersion: LEADERBOARD_HASH_VERSION,
      startedAt,
      endedAt,
    });

    return this.epochRepo.save(epoch);
  }

  async closeEpoch(epochNumber: number): Promise<LeaderboardEpoch | null> {
    const epoch = await this.epochRepo.findOne({ where: { epoch: epochNumber } });
    if (!epoch) return null;

    const entries = await this.getEpochEntries(epochNumber);
    const rows = this.aggregateRankings(entries);
    const root = computeMerkleRoot(this.buildLeaves(rows, epochNumber));

    epoch.merkleRoot = root;
    epoch.actionCount = entries.length;
    epoch.hashVersion = LEADERBOARD_HASH_VERSION;
    epoch.endedAt = new Date();
    return this.epochRepo.save(epoch);
  }

  async getProof(address: string, epoch: number) {
    this.logWithCorrelation('leaderboard.getProof', { address, epoch });
    const epochRecord = await this.epochRepo.findOne({ where: { epoch } });
    if (!epochRecord) {
      return null;
    }

    const allEntries = await this.getEpochEntries(epoch);
    const participantEntries = allEntries.filter(
      (entry) => entry.participantAddress === address,
    );

    if (participantEntries.length === 0) {
      return null;
    }

    const rows = this.aggregateRankings(allEntries);
    const leaves = this.buildLeaves(rows, epoch);
    const row = rows.find((candidate) => candidate.address === address);
    const leafIndex = row ? rows.indexOf(row) : -1;
    const proof = leafIndex >= 0 ? computeMerkleProof(leaves, leafIndex) : null;
    const root = await this.ensureEpochRoot(epochRecord, leaves, allEntries.length);

    const verifiedProof: MerkleProofBundle | null =
      proof && root
        ? {
            ...proof,
            root,
            verified: verifyMerkleProof(
              canonicalLeaf(address, row?.totalXp ?? 0, epoch),
              proof.proof,
              root,
              proof.leafIndex,
            ),
          }
        : null;

    const mappedEntries = participantEntries.map((entry) => ({
      txHash: entry.txHash,
      contract: entry.contract,
      action: entry.contractAction,
      blockNumber: entry.blockNumber,
      xp: entry.contributionXp ?? 0,
      proof: verifiedProof,
      rawEvent: entry.rawEvent,
    }));

    const totalXp = row?.totalXp ?? mappedEntries.reduce((sum, e) => sum + e.xp, 0);

    return {
      address,
      epoch,
      root,
      hashVersion: LEADERBOARD_HASH_VERSION,
      totalXp,
      leaf: verifiedProof?.leaf ?? null,
      proof: verifiedProof?.proof ?? [],
      leafIndex: verifiedProof?.leafIndex ?? null,
      leafVerified: verifiedProof?.verified ?? false,
      entries: mappedEntries,
    };
  }

  async getRankings(epoch?: number, limit = 50, offset = 0): Promise<any[]> {
    const targetEpoch = epoch ?? (await this.getLatestClosedEpoch())?.epoch;
    if (!targetEpoch) return [];

    const boundedLimit = Math.min(Math.max(Math.trunc(limit) || 0, 1), MAX_RANKING_LIMIT);
    const boundedOffset = Math.max(Math.trunc(offset) || 0, 0);

    const epochRecord = await this.epochRepo.findOne({ where: { epoch: targetEpoch } });
    const entries = await this.getEpochEntries(targetEpoch);
    const rows = this.aggregateRankings(entries);
    const leaves = this.buildLeaves(rows, targetEpoch);

    let root = epochRecord?.merkleRoot ?? '';
    if (epochRecord) {
      root = await this.ensureEpochRoot(epochRecord, leaves, entries.length);
    } else {
      root = computeMerkleRoot(leaves);
    }

    const page = rows.slice(boundedOffset, boundedOffset + boundedLimit);

    return page.map((row, pageIndex) => {
      const index = boundedOffset + pageIndex;
      const proof = computeMerkleProof(leaves, index);
      const verifiedProof: MerkleProofBundle | null =
        proof && root
          ? {
              ...proof,
              root,
              verified: verifyMerkleProof(
                canonicalLeaf(row.address, row.totalXp, targetEpoch),
                proof.proof,
                root,
                proof.leafIndex,
              ),
            }
          : null;

      return {
        rank: index + 1,
        address: row.address,
        epoch: targetEpoch,
        totalXp: row.totalXp,
        claimsSettled: row.claimsSettled,
        valuationsProvided: row.valuationsProvided,
        governanceParticipations: row.governanceParticipations,
        proof: verifiedProof,
        sourceTxHash:
          entries.find((entry) => entry.participantAddress === row.address)?.txHash ?? null,
      };
    });
  }

  extractContribution(event: ContractEvent): ContributionExtraction {
    const data = event.data || {};
    const action = event.action;
    const contract = event.contract;

    if (contract === 'claims' && action === 'settled') {
      return {
        address: (data.claimant as string) || event.address || null,
        xp: Math.max(1, Math.floor((data.amount as number) / 1_000_000)),
      };
    }

    if (contract === 'risk_pool') {
      if (action === 'deposit') {
        return {
          address: (data.provider as string) || event.address || null,
          xp: Math.max(1, Math.floor((data.amount as number) / 1_000_000) * 2),
        };
      }
      if (action === 'withdraw') {
        return {
          address: (data.provider as string) || event.address || null,
          xp: 1,
        };
      }
      if (action === 'payout') {
        return {
          address: (data.recipient as string) || event.address || null,
          xp: 3,
        };
      }
    }

    if (contract === 'governance' && action === 'vote') {
      return {
        address: (data.voter as string) || event.address || null,
        xp: 5,
      };
    }

    if (contract === 'oracle' && action === 'ValuationUpdated') {
      return {
        address: event.address || null,
        xp: 10,
      };
    }

    return { address: event.address || null, xp: 0 };
  }

  getEpochNumberFromBlock(blockNumber: number): number {
    const ts = blockNumber * 5_000 + Date.now();
    return getEpochNumber(ts);
  }

  async rebuildEpochAccumulator(epochNumber: number): Promise<string | null> {
    const entries = await this.getEpochEntries(epochNumber);
    const rows = this.aggregateRankings(entries);
    const root = computeMerkleRoot(this.buildLeaves(rows, epochNumber));

    let epoch = await this.epochRepo.findOne({ where: { epoch: epochNumber } });
    if (!epoch) {
      const startedAt = new Date(EPOCH_START + (epochNumber - 1) * WEEK_MS);
      const endedAt = new Date(startedAt.getTime() + WEEK_MS);
      epoch = this.epochRepo.create({
        epoch: epochNumber,
        merkleRoot: root,
        actionCount: entries.length,
        hashVersion: LEADERBOARD_HASH_VERSION,
        startedAt,
        endedAt,
      });
    } else {
      epoch.merkleRoot = root;
      epoch.actionCount = entries.length;
      epoch.hashVersion = LEADERBOARD_HASH_VERSION;
    }

    await this.epochRepo.save(epoch);
    return root;
  }

  private async getEpochEntries(epochNumber: number): Promise<AuditLog[]> {
    return this.auditRepo.find({
      where: {
        action: AuditAction.CONTRACT_EVENT,
        epochNumber,
        chainHash: Not(IsNull()),
      },
      order: { id: 'ASC' },
    });
  }

  private aggregateRankings(entries: AuditLog[]): RankingRow[] {
    const byAddress = new Map<string, RankingRow>();

    for (const entry of entries) {
      const address = entry.participantAddress;
      const xp = Number(entry.contributionXp ?? 0);
      if (!address || xp <= 0) continue;

      const row = byAddress.get(address) ?? {
        address,
        totalXp: 0,
        claimsSettled: 0,
        valuationsProvided: 0,
        governanceParticipations: 0,
      };

      row.totalXp += xp;
      if (entry.contract === 'claims' && entry.contractAction === 'settled') {
        row.claimsSettled += 1;
      }
      if (entry.contract === 'oracle' && entry.contractAction === 'ValuationUpdated') {
        row.valuationsProvided += 1;
      }
      if (entry.contract === 'governance' && entry.contractAction === 'vote') {
        row.governanceParticipations += 1;
      }
      byAddress.set(address, row);
    }

    return Array.from(byAddress.values()).sort((a, b) => {
      if (b.totalXp !== a.totalXp) return b.totalXp - a.totalXp;
      return a.address < b.address ? -1 : a.address > b.address ? 1 : 0;
    });
  }

  private buildLeaves(rows: RankingRow[], epoch: number): string[] {
    return rows.map((row) => canonicalLeaf(row.address, row.totalXp, epoch));
  }

  /**
   * Recompute legacy or missing epoch roots with the current SHA-256 scheme
   * and persist the result so proofs stay verifiable against a stored root.
   */
  private async ensureEpochRoot(
    epochRecord: LeaderboardEpoch,
    leaves: string[],
    entryCount: number,
  ): Promise<string> {
    const computedRoot = computeMerkleRoot(leaves);
    const needsRepair =
      epochRecord.hashVersion !== LEADERBOARD_HASH_VERSION ||
      epochRecord.merkleRoot !== computedRoot;

    if (needsRepair) {
      epochRecord.merkleRoot = computedRoot;
      epochRecord.actionCount = entryCount;
      epochRecord.hashVersion = LEADERBOARD_HASH_VERSION;
      await this.epochRepo.save(epochRecord);
    }

    return computedRoot;
  }

  private async getLatestClosedEpoch(): Promise<LeaderboardEpoch | null> {
    return this.epochRepo.findOne({
      where: { endedAt: Not(IsNull()) },
      order: { epoch: 'DESC' },
    });
  }
}
