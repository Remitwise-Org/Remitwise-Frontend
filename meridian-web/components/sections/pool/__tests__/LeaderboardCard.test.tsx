import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaderboardCard } from '../LeaderboardCard';
import { useLeaderboard } from '@/hooks/useLeaderboard';

vi.mock('@/hooks/useLeaderboard', () => ({
  useLeaderboard: vi.fn(),
}));

vi.mock('framer-motion', () => {
  const motion = new Proxy(
    {},
    {
      get: (_target, tag: string) =>
        ({ children }: { children?: React.ReactNode }) =>
          <>{children}</>,
    },
  );
  return { motion };
});

function mockHook(entries: unknown[]) {
  vi.mocked(useLeaderboard).mockReturnValue({
    entries: entries as ReturnType<typeof useLeaderboard>['entries'],
    total: entries.length,
    isLoading: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  });
}

describe('LeaderboardCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('shows "Unverified" when a proof fails verification', () => {
    mockHook([
      {
        rank: 1,
        address: 'GABC',
        name: 'GABC',
        xp: 15,
        yieldAmount: '',
        verified: true,
        onChainProof: 'leaf',
        proof: { leaf: 'leaf', proof: [], root: 'root', leafIndex: 0 },
        epoch: 1,
        proofVerified: false,
      },
    ]);

    render(<LeaderboardCard />);
    expect(screen.getByText('Unverified')).toBeInTheDocument();
  });

  it('shows "Missing proof" when an entry has no proof', () => {
    mockHook([
      {
        rank: 1,
        address: 'GABC',
        name: 'GABC',
        xp: 15,
        yieldAmount: '',
        verified: false,
        onChainProof: null,
        proof: null,
        epoch: 1,
        proofVerified: false,
      },
    ]);

    render(<LeaderboardCard />);
    expect(screen.getByText('Missing proof')).toBeInTheDocument();
  });

  it('shows "Verified proof" when the proof verifies against the trusted root', () => {
    mockHook([
      {
        rank: 1,
        address: 'GABC',
        name: 'GABC',
        xp: 15,
        yieldAmount: '',
        verified: true,
        onChainProof: 'leaf',
        proof: { leaf: 'leaf', proof: [], root: 'root', leafIndex: 0 },
        epoch: 1,
        proofVerified: true,
      },
    ]);

    render(<LeaderboardCard />);
    expect(screen.getByText('Verified proof')).toBeInTheDocument();
  });
});
