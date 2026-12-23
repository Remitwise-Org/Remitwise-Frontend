import { ConflictException } from '@nestjs/common';
import { IdempotencyProvider } from './idempotency.provider';

describe('IdempotencyProvider', () => {
  function makeRepo() {
    return {
      findOne: jest.fn(),
      delete: jest.fn(),
      create: jest.fn((x: any) => x),
      insert: jest.fn(),
      update: jest.fn(),
      createQueryBuilder: jest.fn(),
    } as any;
  }

  it('executes directly when key is missing', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);
    const op = jest.fn().mockResolvedValue({ ok: true });

    const result = await provider.execute('auth:signin', '', { a: 1 }, op);

    expect(result).toEqual({ ok: true });
    expect(op).toHaveBeenCalledTimes(1);
    expect(repo.findOne).not.toHaveBeenCalled();
  });

  it('stores and replays a completed response for same key and payload', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);
    const op = jest.fn().mockResolvedValue({ token: 'abc' });

    repo.findOne.mockResolvedValueOnce(undefined);
    repo.insert.mockResolvedValueOnce(undefined);
    repo.update.mockResolvedValueOnce({ affected: 1 });

    const first = await provider.execute('auth:signin', 'k1', { email: 'a@b.com' }, op);
    expect(first).toEqual({ token: 'abc' });
    expect(op).toHaveBeenCalledTimes(1);

    // Replay: completed record exists
    repo.findOne.mockResolvedValueOnce({
      scopedKey: 'auth:signin:k1',
      requestHash: (provider as any).hash({ email: 'a@b.com' }),
      status: 'completed',
      responseBody: { token: 'abc' },
      expiresAt: new Date(Date.now() + 60000),
    });

    const second = await provider.execute('auth:signin', 'k1', { email: 'a@b.com' }, op);
    expect(second).toEqual({ token: 'abc' });
    expect(op).toHaveBeenCalledTimes(1);
  });

  it('rejects same key with different payload', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);

    repo.findOne.mockResolvedValueOnce({
      scopedKey: 'auth:signin:k1',
      requestHash: (provider as any).hash({ email: 'a@b.com' }),
      status: 'completed',
      responseBody: { token: 'abc' },
      expiresAt: new Date(Date.now() + 60000),
    });

    await expect(
      provider.execute('auth:signin', 'k1', { email: 'other@b.com' }, jest.fn()),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('rejects concurrent duplicate while in progress', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);

    repo.findOne.mockResolvedValueOnce({
      scopedKey: 'auth:signin:k1',
      requestHash: (provider as any).hash({ email: 'a@b.com' }),
      status: 'in_progress',
      responseBody: null,
      expiresAt: new Date(Date.now() + 60000),
    });

    await expect(
      provider.execute('auth:signin', 'k1', { email: 'a@b.com' }, jest.fn()),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('removes expired records before processing', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);
    const op = jest.fn().mockResolvedValue({ ok: true });

    repo.findOne
      .mockResolvedValueOnce({
        scopedKey: 'auth:signin:k1',
        requestHash: 'old',
        status: 'completed',
        responseBody: { old: true },
        expiresAt: new Date(Date.now() - 1000),
      })
      .mockResolvedValueOnce(undefined); // after delete
    repo.delete.mockResolvedValueOnce({ affected: 1 });
    repo.insert.mockResolvedValueOnce(undefined);
    repo.update.mockResolvedValueOnce({ affected: 1 });

    const result = await provider.execute('auth:signin', 'k1', { email: 'a@b.com' }, op);

    expect(repo.delete).toHaveBeenCalledWith({ scopedKey: 'auth:signin:k1' });
    expect(op).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ ok: true });
  });

  it('cleans up expired records', async () => {
    const repo = makeRepo();
    const provider = new IdempotencyProvider(repo);
    const qb = {
      delete: jest.fn().mockReturnThis(),
      from: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ affected: 2 }),
    };
    repo.createQueryBuilder.mockReturnValue(qb);

    const deleted = await provider.cleanupExpired(new Date('2026-01-01T00:00:00Z'));

    expect(deleted).toBe(2);
    expect(qb.execute).toHaveBeenCalled();
  });
});
