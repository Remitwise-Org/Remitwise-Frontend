import { Injectable, Logger, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { IsNull, MoreThan, Not, Repository } from 'typeorm';
import { User } from 'src/users/user.entity';
import { RefreshToken } from '../entities/refresh-token.entity';
import { VerificationTokenProvider } from './verification-token.provider';
import { HashingProvider } from './hashing';
import { MailProvider } from 'src/mail/providers/mail.provider';
import { AuditService } from '../../audit/audit.service';
import { AuditAction } from '../../audit/audit-log.entity';

/** Password reset tokens expire after 1 hour. */
export const PASSWORD_RESET_TTL_MS = 60 * 60 * 1000;

@Injectable()
export class PasswordResetProvider {
  private readonly logger = new Logger(PasswordResetProvider.name);

  constructor(
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,

    @InjectRepository(RefreshToken)
    private readonly refreshTokenRepository: Repository<RefreshToken>,

    private readonly tokenProvider: VerificationTokenProvider,

    private readonly hashingProvider: HashingProvider,

    private readonly mailService: MailProvider,

    private readonly auditService: AuditService,
  ) {}

  /**
   * Issue a one-time password reset token and email it to the user.
   * Always returns the same acknowledgement so callers cannot enumerate
   * registered emails. Mail send failures are logged and swallowed.
   */
  public async requestReset(email: string) {
    const user = await this.usersRepository.findOne({
      where: { email },
      withDeleted: false,
    });

    if (user) {
      const raw = this.tokenProvider.generate();
      const hashed = await this.tokenProvider.hash(raw);
      const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS);

      await this.usersRepository.update(user.id, {
        passwordResetToken: hashed,
        passwordResetExpires: expiresAt,
      });

      await this.auditService.log({
        entityName: 'PasswordResetToken',
        entityId: user.id,
        action: AuditAction.PASSWORD_RESET_REQUESTED,
        performedById: user.id,
        performedByEmail: user.email,
      });

      try {
        await this.mailService.PasswordResetEmail(user, raw, expiresAt);
      } catch (error) {
        this.logger.error(
          `Failed to send password reset email for user ${user.id}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }

    return {
      status: 'ok',
      message:
        'If that email belongs to an account, a password reset link has been sent.',
    };
  }

  /**
   * Verify a one-time reset token, replace the user's password hash, clear
   * the reset token columns, and revoke active refresh tokens.
   */
  public async confirmReset(rawToken: string, newPassword: string) {
    if (!rawToken || typeof rawToken !== 'string') {
      throw new UnauthorizedException('Invalid or expired password reset token');
    }

    const now = new Date();
    const candidates = await this.usersRepository.find({
      where: {
        passwordResetToken: Not(IsNull()),
        passwordResetExpires: MoreThan(now),
      },
    });

    for (const user of candidates) {
      if (!user.passwordResetToken) {
        continue;
      }

      const matches = await this.tokenProvider.compare(
        rawToken,
        user.passwordResetToken,
      );
      if (!matches) {
        continue;
      }

      const hashedPassword = await this.hashingProvider.hashPassword(newPassword);

      await this.usersRepository.update(user.id, {
        password: hashedPassword,
        passwordResetToken: null,
        passwordResetExpires: null,
      });

      await this.refreshTokenRepository.update(
        { userId: user.id, revokedAt: null },
        { revokedAt: new Date() },
      );

      await this.auditService.log({
        entityName: 'User',
        entityId: user.id,
        action: AuditAction.PASSWORD_RESET_COMPLETED,
        performedById: user.id,
        performedByEmail: user.email,
      });

      return {
        status: 'ok',
        message: 'Password reset successfully.',
      };
    }

    throw new UnauthorizedException('Invalid or expired password reset token');
  }
}
