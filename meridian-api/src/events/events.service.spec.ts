import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ConfigService } from '@nestjs/config';
import { AuditService } from '../audit/audit.service';
import { AuditLog } from '../audit/audit-log.entity';
import { EventsService, RpcProvider, ContractEvent } from './events.service';
import { Webhook } from './webhook.entity';
import { WebhookDelivery } from './webhook-delivery.entity';
import { EventCursor } from './event-cursor.entity';
import { LeaderboardProofService } from '../leaderboard/leaderboard-proof.service';
import { CryptoProvider } from 'src/crypto/providers/crypto.provider';
import * as urlSafety from './url-safety';
import { createHmac, createHash } from 'crypto';

describe('EventsService', () => {
  let service: EventsService;
  let mockAuditService: Partial<AuditService>;
  let mockWebhookRepo: {
    find: jest.Mock;
    create: jest.Mock;
    save: jest.Mock;
    update: jest.Mock;
    findOne: jest.Mock;
    delete: jest.Mock;
  };
  let mockWebhookRepo: Partial<Repository<Webhook>>;
  let mockDeliveryRepo: { create: jest.Mock; save: jest.Mock; find: jest.Mock };
  let mockCursorRepo: { findOne: jest.Mock; update: jest.Mock; createQueryBuilder: jest.Mock };
  let mockLeaseQueryBuilder: {
    insert: jest.Mock;
    into: jest.Mock;
    values: jest.Mock;
    orIgnore: jest.Mock;
    update: jest.Mock;
    set: jest.Mock;
    where: jest.Mock;
    andWhere: jest.Mock;
    execute: jest.Mock;
  };
  let mockConfigService: { get: jest.Mock };
  let mockRpcProvider: RpcProvider;
  let mockLeaderboardService: Partial<LeaderboardProofService>;
  let mockCryptoProvider: {
    isEnabled: jest.Mock;
    encrypt: jest.Mock;
    decrypt: jest.Mock;
    createDek: jest.Mock;
    attachDekToUser: jest.Mock;
  };

  beforeEach(async () => {
    const mockAuditLogRepo = {
      create: jest.fn().mockReturnValue({}),
      save: jest.fn().mockResolvedValue({ id: 1 }),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      count: jest.fn().mockResolvedValue(0),
    };

    mockAuditService = new AuditService(
      mockAuditLogRepo as unknown as Repository<AuditLog>,
      { get: () => 'test-correlation' } as any,
    );
    jest.spyOn(mockAuditService, 'logContractEvent').mockResolvedValue({
      id: 1,
      txHash: '0xtx1',
      contract: 'escrow',
      contractAction: 'created',
      blockNumber: 100,
      chainHash: 'abc123',
      previousHash: null,
      rawEvent: {},
      createdAt: new Date(),
      entityName: 'escrow',
      entityId: null,
      action: 'CONTRACT_EVENT' as any,
      performedById: null,
      performedByEmail: null,
      previousValues: null,
      newValues: null,
      ipAddress: null,
      participantAddress: null,
      contributionXp: 0,
      epochNumber: null,
      correlationId: 'test-correlation',
    } as AuditLog);

    mockWebhookRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockReturnValue({}),
      save: jest.fn().mockImplementation((e) => Promise.resolve(e)),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      findOne: jest.fn().mockResolvedValue(null),
      delete: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockDeliveryRepo = {
      create: jest.fn().mockImplementation((d) => d),
      save: jest.fn().mockImplementation((d) => Promise.resolve(d)),
      find: jest.fn().mockResolvedValue([]),
    };

    mockLeaseQueryBuilder = {
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      update: jest.fn().mockReturnThis(),
      set: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 1 }),
    };

    mockCursorRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
      createQueryBuilder: jest.fn().mockReturnValue(mockLeaseQueryBuilder),
    };

    mockConfigService = { get: jest.fn() };

    mockLeaderboardService = {
      extractContribution: jest.fn().mockReturnValue({ address: null, xp: 0 }),
      getEpochNumberFromBlock: jest.fn().mockReturnValue(1),
    };

    mockCryptoProvider = {
      isEnabled: jest.fn().mockReturnValue(true),
      encrypt: jest.fn().mockResolvedValue({ ciphertext: 'envelope', dekId: 'dek-1' }),
      decrypt: jest.fn().mockResolvedValue('the-plain-secret'),
      createDek: jest.fn(),
      attachDekToUser: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EventsService,
        { provide: AuditService, useValue: mockAuditService },
        { provide: getRepositoryToken(Webhook), useValue: mockWebhookRepo },
        { provide: getRepositoryToken(WebhookDelivery), useValue: mockDeliveryRepo },
        { provide: getRepositoryToken(EventCursor), useValue: mockCursorRepo },
        { provide: ConfigService, useValue: mockConfigService },
        { provide: LeaderboardProofService, useValue: mockLeaderboardService },
        { provide: CryptoProvider, useValue: mockCryptoProvider },
        {
          provide: require('../common/correlation/correlation-id.store')
            .CorrelationIdStore,
          useValue: { get: () => 'test-correlation', run: (_id: string, fn: () => unknown) => fn() },
        },
      ],
    }).compile();

    service = module.get<EventsService>(EventsService);
    service.stopPolling();
    jest
      .spyOn(urlSafety, 'resolveSafeCallbackUrl')
      .mockImplementation(async (value) => ({
        url: new URL(value),
        address: '93.184.216.34',
        family: 4,
      }));

    const events: ContractEvent[] = [
      {
        txHash: '0xtx1',
        contract: 'escrow',
        action: 'created',
        blockNumber: 100,
        data: { amount: '1000' },
        address: 'GABC…',
      },
      {
        txHash: '0xtx2',
        contract: 'governance',
        action: 'proposed',
        blockNumber: 101,
        data: { proposalId: '42' },
      },
    ];

    mockRpcProvider = {
      getLatestBlockNumber: jest.fn().mockResolvedValue(101),
      getEvents: jest.fn().mockResolvedValue(events),
    };
    service.setProvider(mockRpcProvider);
  });

  describe('pollContractEvents', () => {
    it('should poll and ingest contract events', async () => {
      await service.pollContractEvents();

      expect(mockRpcProvider.getLatestBlockNumber).toHaveBeenCalled();
      expect(mockRpcProvider.getEvents).toHaveBeenCalledWith(1, 101);
      expect(mockAuditService.logContractEvent).toHaveBeenCalledTimes(2);
    });

    it('should not re-process already polled blocks', async () => {
      await service.pollContractEvents();
      (mockAuditService.logContractEvent as jest.Mock).mockClear();

      await service.pollContractEvents();
      expect(mockAuditService.logContractEvent).not.toHaveBeenCalled();
    });

    it('should handle RPC provider errors gracefully', async () => {
      mockRpcProvider.getLatestBlockNumber = jest
        .fn()
        .mockRejectedValue(new Error('RPC timeout'));

      await expect(service.pollContractEvents()).resolves.not.toThrow();
    });
  });

  describe('findAuditLogs', () => {
    it('should return paginated audit logs', async () => {
      const mockFind = jest
        .spyOn(mockAuditService['auditRepo'], 'find')
        .mockResolvedValue([{ id: 1 } as AuditLog]);
      jest.spyOn(mockAuditService['auditRepo'], 'count').mockResolvedValue(1);

      const result = await service.findAuditLogs({ limit: 10 });
      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
    });
  });

  describe('findByTxHash', () => {
    it('should find audit log by tx hash', async () => {
      jest
        .spyOn(mockAuditService['auditRepo'], 'findOne')
        .mockResolvedValue({ txHash: '0xtx1' } as AuditLog);

      const result = await service.findByTxHash('0xtx1');
      expect(result).not.toBeNull();
      expect(result!.txHash).toBe('0xtx1');
    });

    it('should return null for unknown tx hash', async () => {
      const result = await service.findByTxHash('0xunknown');
      expect(result).toBeNull();
    });
  });

  describe('verifyHashChain', () => {
    it('should return valid for empty chain', async () => {
      jest.spyOn(mockAuditService['auditRepo'], 'find').mockResolvedValue([]);

      const result = await service.verifyHashChain();
      expect(result.valid).toBe(true);
      expect(result.entries).toBe(0);
    });

    it('should detect tampering in a historical audit entry', async () => {
      const tamperedEntries = [
        {
          id: 1,
          txHash: '0xtx1',
          contract: 'escrow',
          contractAction: 'created',
          blockNumber: 100,
          rawEvent: {},
          previousHash: null,
          chainHash: 'tampered-hash',
        },
        {
          id: 2,
          txHash: '0xtx2',
          contract: 'governance',
          contractAction: 'proposed',
          blockNumber: 101,
          rawEvent: {},
          previousHash: 'tampered-hash',
          chainHash: 'hash-2',
        },
      ] as AuditLog[];

      jest.spyOn(mockAuditService['auditRepo'], 'find').mockResolvedValue(tamperedEntries);

      const result = await service.verifyHashChain();
      expect(result.valid).toBe(false);
      expect(result.tamperedAt).toBe(1);
    });
  });

  describe('buildMerkleProof', () => {
    it('should produce a verifiable merkle proof for a leaderboard entry', async () => {
      const entries = [
        { id: 1, chainHash: 'leaf-1' },
        { id: 2, chainHash: 'leaf-2' },
        { id: 3, chainHash: 'leaf-3' },
      ] as AuditLog[];

      const proof = await service.buildMerkleProof(2, entries);

      expect(proof).toBeDefined();
      expect(proof?.verified).toBe(true);
      expect(service.verifyMerkleProof(proof!.leaf, proof!.proof, proof!.root)).toBe(true);
    });

    it('should reject forged merkle proofs', () => {
      expect(service.verifyMerkleProof('forged-leaf', ['fake-proof'], 'root')).toBe(false);
    });
  });

  describe('registerWebhook', () => {
    it('should register a webhook with generated secret', async () => {
      const result = await service.registerWebhook(42, {
        url: 'https://example.com/webhook',
        contract: 'escrow',
        action: 'created',
      });

      expect(mockWebhookRepo.create).toHaveBeenCalled();
      expect(mockWebhookRepo.save).toHaveBeenCalled();
    });

    it('encrypts the secret at rest and returns the plaintext once (issue #631)', async () => {
      (mockWebhookRepo.create as jest.Mock).mockImplementation((entity) => entity);
      (mockWebhookRepo.save as jest.Mock).mockImplementation((entity) =>
        Promise.resolve({ id: 'wh-1', ...entity }),
      );

      const result = await service.registerWebhook(42, {
        url: 'https://example.com/webhook',
      });

      expect(mockWebhookRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          ownerId: 42,
          url: 'https://example.com/webhook',
        }),
      );
      expect(mockWebhookRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          secret: null,
          secretHash: expect.any(String),
          encryptedData: 'envelope',
          dataEncryptionKeyId: 'dek-1',
        }),
      );
      expect(result.secret).toMatch(/^[0-9a-f]{64}$/);
      expect(result).not.toHaveProperty('encryptedData');
      expect(result).not.toHaveProperty('secretHash');
    });

    it('rejects callbacks that do not pass URL safety validation', async () => {
      jest
        .spyOn(urlSafety, 'resolveSafeCallbackUrl')
        .mockRejectedValue(new Error('unsafe destination'));

      await expect(
        service.registerWebhook(42, {
          url: 'https://internal.example/webhook',
        }),
      ).rejects.toThrow('unsafe destination');
      expect(mockWebhookRepo.create).not.toHaveBeenCalled();
    });
  });

  describe('owner-scoped webhook management', () => {
    it('only lists owned webhooks and does not expose signing material', async () => {
      mockWebhookRepo.find.mockResolvedValue([
        {
          id: 'webhook-1',
          url: 'https://hooks.example.com',
          ownerId: 42,
          contract: null,
          action: null,
          address: null,
          active: true,
          failureCount: 0,
          lastTriggeredAt: null,
          createdAt: new Date(),
          secret: 'private-secret',
          secretHash: 'secret-hash',
          encryptedData: 'encrypted-secret',
        } as Webhook,
      ]);

      const result = await service.listWebhooks(42);

      expect(mockWebhookRepo.find).toHaveBeenCalledWith({
        where: { ownerId: 42 },
        order: { createdAt: 'DESC' },
      });
      expect(result[0]).not.toHaveProperty('secret');
      expect(result[0]).not.toHaveProperty('secretHash');
      expect(result[0]).not.toHaveProperty('encryptedData');
    });

    it('deletes only when both the webhook id and owner match', async () => {
      await service.deleteWebhook(42, 'webhook-1');

      expect(mockWebhookRepo.delete).toHaveBeenCalledWith({
        id: 'webhook-1',
        ownerId: 42,
      });
    });
  });

  describe('deliverWebhooks', () => {
    it('signs deliveries with the current rotated secret', async () => {
      const webhook = {
        id: 'webhook-1',
        url: 'https://hooks.example.com',
        ownerId: 42,
        contract: 'escrow',
        action: 'created',
        address: null,
        active: true,
        secret: null,
        encryptedData: null,
        dataEncryptionKeyId: null,
        secretHash: null,
        failureCount: 0,
      } as Webhook;
      const encryptedSecrets = new Map<string, string>();
      mockCryptoProvider.encrypt.mockImplementation(async (secret: string) => {
        encryptedSecrets.set(secret, secret);
        return { ciphertext: secret, dekId: 'dek-rotated' };
      });
      mockCryptoProvider.decrypt.mockImplementation(
        async (ciphertext: string) => encryptedSecrets.get(ciphertext)!,
      );
      mockWebhookRepo.findOne.mockResolvedValue(webhook);
      mockWebhookRepo.save.mockImplementation(async (value) => value);

      const rotated = await service.rotateWebhookSecret(42, 'webhook-1');
      expect(rotated.secret).toMatch(/^[0-9a-f]{64}$/);
      expect(webhook.secretHash).toBe(
        createHash('sha256').update(rotated.secret).digest('hex'),
      );
      expect(rotated).not.toHaveProperty('encryptedData');
      expect(mockWebhookRepo.findOne).toHaveBeenCalledWith({
        where: { id: 'webhook-1', ownerId: 42 },
      });

      const sendRequest = jest
        .spyOn(service as any, 'postWebhook')
        .mockResolvedValue(true);
      mockWebhookRepo.find.mockResolvedValue([webhook]);
      await (service as any).deliverWebhooks(
        {
          txHash: '0xtx1',
          contract: 'escrow',
          action: 'created',
          blockNumber: 100,
        },
        { id: 1, chainHash: 'chain-hash', correlationId: 'corr' } as AuditLog,
      );

      const [, payload, headers] = sendRequest.mock.calls[0] as [
        unknown,
        string,
        Record<string, string>,
      ];
      expect(headers['X-Webhook-Signature']).toBe(
        createHmac('sha256', rotated.secret).update(payload).digest('hex'),
      );
    });

    it('rejects delivery if the callback resolves to a private address', async () => {
      const webhook = {
        id: 'webhook-1',
        url: 'https://hooks.example.com',
        ownerId: 42,
        contract: 'escrow',
        action: 'created',
        address: null,
        active: true,
        secret: 'secret',
        encryptedData: null,
        failureCount: 0,
      } as Webhook;
      mockWebhookRepo.find
        .mockResolvedValueOnce([webhook])
        .mockResolvedValue([]);
      jest
        .spyOn(urlSafety, 'resolveSafeCallbackUrl')
        .mockRejectedValue(new Error('private callback address'));
      const sendRequest = jest.spyOn(service as any, 'postWebhook');

      await service.pollContractEvents();

      expect(sendRequest).not.toHaveBeenCalled();
      expect(mockWebhookRepo.update).toHaveBeenCalledWith('webhook-1', {
        failureCount: 1,
      });
    });
  });

  describe('cursor persistence and poll lease (issue #1866)', () => {
    it('resumes from the persisted cursor instead of ledger 0', async () => {
      mockCursorRepo.findOne.mockResolvedValue({
        streamName: 'contract-events',
        lastLedger: 50,
        pagingToken: null,
      });

      await service.pollContractEvents();

      expect(mockRpcProvider.getLatestBlockNumber).toHaveBeenCalled();
      expect(mockRpcProvider.getEvents).toHaveBeenCalledWith(51, 101);
    });

    it('persists the advanced cursor after a successful poll', async () => {
      await service.pollContractEvents();

      expect(mockCursorRepo.update).toHaveBeenCalledWith(
        { streamName: 'contract-events' },
        { lastLedger: 101, pagingToken: null },
      );
    });

    it('does not poll while another replica holds the lease', async () => {
      mockLeaseQueryBuilder.execute.mockResolvedValue({ affected: 0 });

      await service.pollContractEvents();

      expect(mockRpcProvider.getLatestBlockNumber).not.toHaveBeenCalled();
      expect(mockCursorRepo.update).not.toHaveBeenCalledWith(
        { streamName: 'contract-events' },
        expect.objectContaining({ lastLedger: 101 }),
      );
    });

    it('takes the lease with a conditional update guarded on expiry', async () => {
      await service.pollContractEvents();

      const andWhereArgs = mockLeaseQueryBuilder.andWhere.mock.calls[0];
      expect(andWhereArgs[0]).toContain('lease_expires_at < :now');
      expect(andWhereArgs[1]).toEqual(
        expect.objectContaining({ owner: expect.stringContaining(':') }),
      );
    });
  });

  describe('webhook delivery retries (issue #1866)', () => {
    const webhook = {
      id: 'wh-1',
      url: 'https://example.test/hook',
      isActive: true,
      failureCount: 0,
      secret: 's3cret',
      encryptedData: null,
    } as unknown as Webhook;

    function makeDelivery(overrides: Partial<WebhookDelivery> = {}): WebhookDelivery {
      return {
        id: 'd-1',
        webhookId: 'wh-1',
        payload: { txHash: '0xtx1' },
        status: 'pending',
        attempts: 0,
        nextAttemptAt: new Date(0),
        lastError: null,
        ...overrides,
      } as WebhookDelivery;
    }

    beforeEach(() => {
      (mockWebhookRepo.findOne as jest.Mock).mockResolvedValue(webhook);
    });

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('delivers a due delivery and resets the failure count', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue({ ok: true, status: 200 } as Response);
      const delivery = makeDelivery();

      await service.attemptDelivery(delivery);

      expect(delivery.status).toBe('delivered');
      expect(delivery.nextAttemptAt).toBeNull();
      expect(mockWebhookRepo.update).toHaveBeenCalledWith(
        'wh-1',
        expect.objectContaining({ failureCount: 0 }),
      );
    });

    it('schedules a retry with exponential backoff on failure', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 500 } as Response);
      jest.spyOn(Math, 'random').mockReturnValue(0);
      const delivery = makeDelivery();
      const before = Date.now();

      await service.attemptDelivery(delivery);

      expect(delivery.status).toBe('pending');
      expect(delivery.attempts).toBe(1);
      expect(delivery.nextAttemptAt!.getTime()).toBeGreaterThanOrEqual(before + 1000);
      expect(delivery.nextAttemptAt!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    });

    it('doubles the delay per attempt and caps it', () => {
      jest.spyOn(Math, 'random').mockReturnValue(0);

      expect(service.backoffDelayMs(1)).toBe(1000);
      expect(service.backoffDelayMs(2)).toBe(2000);
      expect(service.backoffDelayMs(3)).toBe(4000);
      expect(service.backoffDelayMs(10)).toBe(60000);
    });

    it('marks the delivery failed and audits it after the attempt cap', async () => {
      jest.spyOn(global, 'fetch').mockResolvedValue({ ok: false, status: 500 } as Response);
      const delivery = makeDelivery({ attempts: 4 });

      await service.attemptDelivery(delivery);

      expect(delivery.status).toBe('failed');
      expect(delivery.nextAttemptAt).toBeNull();
      expect(mockWebhookRepo.update).toHaveBeenCalledWith(
        'wh-1',
        expect.objectContaining({ failureCount: 1 }),
      );
      expect(mockAuditService['auditRepo'].save).toHaveBeenCalled();
    });
  });
});
