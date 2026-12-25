import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { LeaderboardProofService } from './leaderboard-proof.service';
import { LeaderboardEpoch } from './leaderboard-epoch.entity';
import { AuditLog } from '../audit/audit-log.entity';
import { CorrelationIdStore } from '../common/correlation/correlation-id.store';
import {
  LEADERBOARD_HASH_VERSION,
  canonicalLeaf,
  computeMerkleRoot,
  verifyMerkleProof,
} from './leaderboard-merkle';

// Shared SHA-256 test vectors. meridian-web asserts the same values in
// `lib/merkle-proof.test.ts`: three leaves for epoch 1 with scores 15, 8, 3.
const VECTOR_LEAVES = [
  canonicalLeaf('GABC', 15, 1),
  canonicalLeaf('GDEF', 8, 1),
  canonicalLeaf('GHIJ', 3, 1),
];
const VECTOR_LEAF_GABC = 'fe07622d194b88693afcac37ba4f5c22e19265cb9bdcff763fd7b8f82650b52c';
const VECTOR_LEAF_GDEF = '46176d0e94942060283ce35b2e6d020b0f61393daf4a5feeba181118894fe138';
const VECTOR_ROOT = 'bc0d5c1c46d5ba7276f87cf717f66661251850cf2f1fbc2b6b8e58ff369568bc';
const VECTOR_PROOF_GABC = [
  VECTOR_LEAF_GDEF,
  '35c815776c6f118de6bc3d148f120edfaa3c46b649f9256a4c083d697aa9d3ae',
];
const VECTOR_PROOF_GHIJ = [
  '97f0cba00596967df3dfdc7bfd76d693403f77d38505719abfc84b2cc9b27059',
  '1f2158cb703a122c9dff0602e798389a1fc0116febe54069e56c1ebbaa3806ce',
];

function makeEntries(): AuditLog[] {
  return [
    {
      id: 1,
      chainHash: 'hash-1',
      participantAddress: 'GABC',
      contributionXp: 10,
      epochNumber: 1,
      txHash: 'tx-1',
      contract: 'claims',
      contractAction: 'settled',
      blockNumber: 1,
      rawEvent: null,
    },
    {
      id: 2,
      chainHash: 'hash-2',
      participantAddress: 'GABC',
      contributionXp: 5,
      epochNumber: 1,
      txHash: 'tx-2',
      contract: 'governance',
      contractAction: 'vote',
      blockNumber: 2,
      rawEvent: null,
    },
    {
      id: 3,
      chainHash: 'hash-3',
      participantAddress: 'GDEF',
      contributionXp: 8,
      epochNumber: 1,
      txHash: 'tx-3',
      contract: 'oracle',
      contractAction: 'ValuationUpdated',
      blockNumber: 3,
      rawEvent: null,
    },
    {
      id: 4,
      chainHash: 'hash-4',
      participantAddress: 'GHIJ',
      contributionXp: 3,
      epochNumber: 1,
      txHash: 'tx-4',
      contract: 'risk_pool',
      contractAction: 'deposit',
      blockNumber: 4,
      rawEvent: null,
    },
  ] as unknown as AuditLog[];
}

describe('LeaderboardProofService', () => {
  let service: LeaderboardProofService;
  let mockEpochRepo: Partial<Repository<LeaderboardEpoch>>;
  let mockAuditRepo: Partial<Repository<AuditLog>>;

  beforeEach(async () => {
    mockEpochRepo = {
      findOne: jest.fn().mockResolvedValue(null),
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn().mockImplementation((e) => e),
      save: jest.fn().mockImplementation((e) => Promise.resolve(e)),
    };

    mockAuditRepo = {
      find: jest.fn().mockResolvedValue([]),
    };

    const module = await Test.createTestingModule({
      providers: [
        LeaderboardProofService,
        { provide: getRepositoryToken(LeaderboardEpoch), useValue: mockEpochRepo },
        { provide: getRepositoryToken(AuditLog), useValue: mockAuditRepo },
        {
          provide: CorrelationIdStore,
          useValue: { get: () => 'test-correlation', run: (_id: string, fn: () => unknown) => fn() },
        },
      ],
    }).compile();

    service = module.get(LeaderboardProofService);
  });

  it('computes the shared SHA-256 Merkle vector', () => {
    expect(computeMerkleRoot(VECTOR_LEAVES)).toBe(VECTOR_ROOT);
    expect(verifyMerkleProof(VECTOR_LEAVES[0], VECTOR_PROOF_GABC, VECTOR_ROOT, 0)).toBe(true);
    expect(verifyMerkleProof(VECTOR_LEAVES[2], VECTOR_PROOF_GHIJ, VECTOR_ROOT, 2)).toBe(true);
  });

  it('should compute SHA-256 Merkle proofs for verified leaderboard entries', async () => {
    const entries = makeEntries();

    jest
      .spyOn(mockEpochRepo, 'findOne')
      .mockResolvedValue({ epoch: 1, merkleRoot: '', actionCount: 0, hashVersion: 1 } as LeaderboardEpoch);
    jest.spyOn(mockAuditRepo, 'find').mockResolvedValue(entries);

    const result = await service.getProof('GABC', 1);
    expect(result).toBeDefined();
    expect(result?.entries).toHaveLength(2);
    expect(result?.totalXp).toBe(15);
    expect(result?.root).toBe(VECTOR_ROOT);
    expect(result?.hashVersion).toBe(LEADERBOARD_HASH_VERSION);
    expect(result?.leaf).toBe(VECTOR_LEAF_GABC);
    expect(result?.entries[0]?.proof?.verified).toBe(true);
    expect(result?.entries[0]?.proof?.proof).toEqual(VECTOR_PROOF_GABC);

    // Repaired legacy epochs are persisted with the new hash version.
    expect(mockEpochRepo.save).toHaveBeenCalled();
  });

  it('verifies a proof from the API in the shared vector and rejects a tampered score', async () => {
    const entries = makeEntries();
    jest
      .spyOn(mockEpochRepo, 'findOne')
      .mockResolvedValue({ epoch: 1, merkleRoot: VECTOR_ROOT, actionCount: 4, hashVersion: 2 } as LeaderboardEpoch);
    jest.spyOn(mockAuditRepo, 'find').mockResolvedValue(entries);

    const result = await service.getProof('GABC', 1);
    const proof = result!.entries[0]!.proof!;

    expect(
      verifyMerkleProof(canonicalLeaf('GABC', 15, 1), proof.proof, result!.root, proof.leafIndex),
    ).toBe(true);
    expect(
      verifyMerkleProof(canonicalLeaf('GABC', 16, 1), proof.proof, result!.root, proof.leafIndex),
    ).toBe(false);
  });

  it('should return null for unknown address/epoch', async () => {
    jest.spyOn(mockEpochRepo, 'findOne').mockResolvedValue(null);
    const result = await service.getProof('UNKNOWN', 1);
    expect(result).toBeNull();
  });

  it('should return null when the address has no entries in the epoch', async () => {
    jest
      .spyOn(mockEpochRepo, 'findOne')
      .mockResolvedValue({ epoch: 1, merkleRoot: '', actionCount: 0, hashVersion: 2 } as LeaderboardEpoch);
    jest.spyOn(mockAuditRepo, 'find').mockResolvedValue(makeEntries());

    const result = await service.getProof('UNKNOWN', 1);
    expect(result).toBeNull();
  });

  it('returns ranked entries with proofs and supports limit/offset', async () => {
    const entries = makeEntries();
    jest
      .spyOn(mockEpochRepo, 'findOne')
      .mockResolvedValue({ epoch: 1, merkleRoot: VECTOR_ROOT, actionCount: 4, hashVersion: 2 } as LeaderboardEpoch);
    jest.spyOn(mockAuditRepo, 'find').mockResolvedValue(entries);

    const rankings = await service.getRankings(1);
    expect(rankings).toHaveLength(3);
    expect(rankings.map((r) => r.address)).toEqual(['GABC', 'GDEF', 'GHIJ']);
    expect(rankings[0].totalXp).toBe(15);
    expect(rankings[0].proof.leaf).toBe(VECTOR_LEAF_GABC);
    expect(rankings[0].proof.proof).toEqual(VECTOR_PROOF_GABC);
    expect(rankings[0].proof.verified).toBe(true);
    expect(
      verifyMerkleProof(
        canonicalLeaf('GABC', 16, 1),
        rankings[0].proof.proof,
        rankings[0].proof.root,
        rankings[0].proof.leafIndex,
      ),
    ).toBe(false);

    const page = await service.getRankings(1, 1, 1);
    expect(page).toHaveLength(1);
    expect(page[0].rank).toBe(2);
    expect(page[0].address).toBe('GDEF');
  });

  it('closes an epoch with a SHA-256 root and hash version 2', async () => {
    const epoch = { epoch: 1, merkleRoot: '', actionCount: 0, hashVersion: 1, endedAt: null } as LeaderboardEpoch;
    jest.spyOn(mockEpochRepo, 'findOne').mockResolvedValue(epoch);
    jest.spyOn(mockAuditRepo, 'find').mockResolvedValue(makeEntries());

    const closed = await service.closeEpoch(1);
    expect(closed?.merkleRoot).toBe(VECTOR_ROOT);
    expect(closed?.hashVersion).toBe(LEADERBOARD_HASH_VERSION);
    expect(closed?.actionCount).toBe(4);
    expect(closed?.endedAt).toBeInstanceOf(Date);
  });

  it('should extract contribution from settled claim', () => {
    const event = {
      txHash: '0x1',
      contract: 'claims',
      action: 'settled',
      blockNumber: 100,
      data: { claimant: 'GABC', amount: 10_000_000 },
      address: 'GABC',
    } as any;

    const extraction = service.extractContribution(event);
    expect(extraction.address).toBe('GABC');
    expect(extraction.xp).toBeGreaterThan(0);
  });

  it('should extract contribution from governance vote', () => {
    const event = {
      txHash: '0x2',
      contract: 'governance',
      action: 'vote',
      blockNumber: 101,
      data: { voter: 'GDEF' },
      address: 'GDEF',
    } as any;

    const extraction = service.extractContribution(event);
    expect(extraction.address).toBe('GDEF');
    expect(extraction.xp).toBe(5);
  });

  it('should extract contribution from oracle valuation update', () => {
    const event = {
      txHash: '0x3',
      contract: 'oracle',
      action: 'ValuationUpdated',
      blockNumber: 102,
      data: {},
      address: 'GHIJ',
    } as any;

    const extraction = service.extractContribution(event);
    expect(extraction.address).toBe('GHIJ');
    expect(extraction.xp).toBe(10);
  });
});
