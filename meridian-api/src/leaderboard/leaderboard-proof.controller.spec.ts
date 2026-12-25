import { Test, TestingModule } from '@nestjs/testing';
import { LeaderboardController } from './leaderboard-proof.controller';
import { LeaderboardProofService } from './leaderboard-proof.service';

describe('LeaderboardProofController', () => {
  let controller: LeaderboardController;
  let service: LeaderboardProofService;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [LeaderboardController],
      providers: [
        {
          provide: LeaderboardProofService,
          useValue: {
            getProof: jest.fn().mockResolvedValue({
              address: 'GABC',
              epoch: 1,
              root: 'root',
              totalXp: 10,
              entries: [
                {
                  txHash: 'tx-1',
                  contract: 'claims',
                  action: 'settled',
                  blockNumber: 1,
                  xp: 10,
                  proof: null,
                  rawEvent: null,
                },
              ],
            }),
            getRankings: jest.fn().mockResolvedValue([]),
          },
        },
      ],
    }).compile();

    controller = module.get<LeaderboardController>(LeaderboardController);
    service = module.get<LeaderboardProofService>(LeaderboardProofService);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });

  it('should return proof for valid address and epoch', async () => {
    const result = await controller.getProof({ address: 'GABC', epoch: 1 } as any);
    expect(service.getProof).toHaveBeenCalledWith('GABC', 1);
    expect(result.address).toBe('GABC');
  });

  it('forwards epoch, limit and offset to getRankings', async () => {
    await controller.getLeaderboard({ epoch: 2, limit: 25, offset: 5 } as any);
    expect(service.getRankings).toHaveBeenCalledWith(2, 25, 5);
  });
});
