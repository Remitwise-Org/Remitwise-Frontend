jest.mock('src/users/user.entity', () => ({ User: class User {} }), {
  virtual: true,
});
jest.mock('../../audit/audit.service', () => ({
  AuditService: class AuditService {},
}));
jest.mock('src/mail/providers/mail.provider', () => ({
  MailProvider: class MailProvider {},
}), { virtual: true });

import { UnauthorizedException } from '@nestjs/common';
import { PasswordResetProvider } from './password-reset.provider';

describe('PasswordResetProvider', () => {
  let provider: PasswordResetProvider;
  let usersRepository: {
    findOne: jest.Mock;
    find: jest.Mock;
    update: jest.Mock;
  };
  let refreshTokenRepository: {
    update: jest.Mock;
  };
  let tokenProvider: {
    generate: jest.Mock;
    hash: jest.Mock;
    compare: jest.Mock;
  };
  let hashingProvider: {
    hashPassword: jest.Mock;
  };
  let mailService: {
    PasswordResetEmail: jest.Mock;
  };
  let auditService: {
    log: jest.Mock;
  };

  const sampleUser: any = {
    id: 42,
    email: 'user@example.com',
    firstName: 'Ada',
    passwordResetToken: 'hashed-reset-token',
    passwordResetExpires: new Date(Date.now() + 60_000),
  };

  beforeEach(() => {
    usersRepository = {
      findOne: jest.fn(),
      find: jest.fn(async () => [sampleUser]),
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    refreshTokenRepository = {
      update: jest.fn().mockResolvedValue({ affected: 1 }),
    };
    tokenProvider = {
      generate: jest.fn(() => 'raw-reset-token'),
      hash: jest.fn(async () => 'hashed-reset-token'),
      compare: jest.fn(async () => false),
    };
    hashingProvider = {
      hashPassword: jest.fn(async () => 'hashed-new-password'),
    };
    mailService = {
      PasswordResetEmail: jest.fn().mockResolvedValue(undefined),
    };
    auditService = {
      log: jest.fn(async () => undefined),
    };

    provider = new PasswordResetProvider(
      usersRepository as any,
      refreshTokenRepository as any,
      tokenProvider as any,
      hashingProvider as any,
      mailService as any,
      auditService as any,
    );
  });

  describe('requestReset', () => {
    it('hashes the reset token, persists expiry, sends mail, and logs audit event', async () => {
      usersRepository.findOne.mockResolvedValueOnce(sampleUser);

      const res = await provider.requestReset(sampleUser.email);

      expect(res).toMatchObject({ status: 'ok' });
      expect(tokenProvider.generate).toHaveBeenCalledTimes(1);
      expect(tokenProvider.hash).toHaveBeenCalledWith('raw-reset-token');
      expect(usersRepository.update).toHaveBeenCalledWith(
        sampleUser.id,
        expect.objectContaining({
          passwordResetToken: 'hashed-reset-token',
          passwordResetExpires: expect.any(Date),
        }),
      );
      expect(mailService.PasswordResetEmail).toHaveBeenCalledWith(
        sampleUser,
        'raw-reset-token',
        expect.any(Date),
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_REQUESTED',
          entityId: sampleUser.id,
        }),
      );
    });

    it('returns the same acknowledgement for an unknown email without sending mail', async () => {
      usersRepository.findOne.mockResolvedValueOnce(null);

      const res = await provider.requestReset('ghost@example.com');

      expect(res).toMatchObject({ status: 'ok' });
      expect(tokenProvider.generate).not.toHaveBeenCalled();
      expect(usersRepository.update).not.toHaveBeenCalled();
      expect(mailService.PasswordResetEmail).not.toHaveBeenCalled();
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('does not throw if sending the reset email fails', async () => {
      usersRepository.findOne.mockResolvedValueOnce(sampleUser);
      mailService.PasswordResetEmail.mockRejectedValueOnce(new Error('SMTP down'));

      await expect(provider.requestReset(sampleUser.email)).resolves.toMatchObject({
        status: 'ok',
      });
    });
  });

  describe('confirmReset', () => {
    it('updates the password hash, clears reset columns, revokes refresh tokens, and audits', async () => {
      tokenProvider.compare.mockResolvedValueOnce(true);

      const res = await provider.confirmReset('raw-reset-token', 'NewPassword123!');

      expect(res).toMatchObject({ status: 'ok' });
      expect(hashingProvider.hashPassword).toHaveBeenCalledWith('NewPassword123!');
      expect(usersRepository.update).toHaveBeenCalledWith(sampleUser.id, {
        password: 'hashed-new-password',
        passwordResetToken: null,
        passwordResetExpires: null,
      });
      expect(refreshTokenRepository.update).toHaveBeenCalledWith(
        { userId: sampleUser.id, revokedAt: null },
        { revokedAt: expect.any(Date) },
      );
      expect(auditService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'PASSWORD_RESET_COMPLETED',
          entityId: sampleUser.id,
        }),
      );
    });

    it('throws UnauthorizedException when no candidate token matches', async () => {
      tokenProvider.compare.mockResolvedValue(false);

      await expect(
        provider.confirmReset('wrong-token', 'NewPassword123!'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(hashingProvider.hashPassword).not.toHaveBeenCalled();
      expect(usersRepository.update).not.toHaveBeenCalled();
      expect(refreshTokenRepository.update).not.toHaveBeenCalled();
      expect(auditService.log).not.toHaveBeenCalled();
    });

    it('throws UnauthorizedException for empty token input', async () => {
      await expect(
        provider.confirmReset('', 'NewPassword123!'),
      ).rejects.toBeInstanceOf(UnauthorizedException);
      expect(usersRepository.find).not.toHaveBeenCalled();
    });
  });
});
