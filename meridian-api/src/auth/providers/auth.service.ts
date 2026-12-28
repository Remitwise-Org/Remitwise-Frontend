import { Injectable, Logger, Optional } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { SignInDto } from '../dto/sign-in.dto';
import { SignInProviders } from './sign-in.providers';
import { RefreshTokenDto } from '../dto/refresh-token-dto';
import { RefreshTokenProvider } from './refreshToken.provider';
import { VerifyEmailProvider } from './verify-email.provider';
import { PasswordResetProvider } from './password-reset.provider';
import { User } from 'src/users/user.entity';
import { AuditService } from '../../audit/audit.service';
import { AuditAction } from '../../audit/audit-log.entity';
import { IdempotencyProvider } from './idempotency.provider';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly signInProviders: SignInProviders,
    private readonly refreshTokenProvider: RefreshTokenProvider,
    private readonly verifyEmailProvider: VerifyEmailProvider,
    @InjectRepository(User)
    private readonly usersRepository: Repository<User>,
    private readonly auditService: AuditService,
    private readonly idempotencyProvider: IdempotencyProvider,
    @Optional()
    private readonly passwordResetProvider?: PasswordResetProvider,
  ) {}

  /**
   * Wraps an operation with idempotency key handling.
   *
   * When `key` is undefined or empty, the operation is executed directly.
   * Otherwise the key is scoped to the auth route/operation and delegated to
   * the persisted IdempotencyProvider (request-hash binding, conflict
   * detection, in-progress locking, TTL expiry).
   */
  private async withIdempotency<T>(
    scope: string,
    key: string | undefined,
    request: unknown,
    operation: () => Promise<T>,
  ): Promise<T> {
    if (!key) return operation();
    return this.idempotencyProvider.execute(scope, key, request, operation);
  }

  public async SignIn(signInDto: SignInDto, idempotencyKey?: string) {
    return await this.withIdempotency(
      'auth:signin',
      idempotencyKey,
      signInDto,
      () => this.signInProviders.SignIn(signInDto),
    );
  }

  /**
   * Email-verification (issue #435): consume a raw verification token from
   * the signup mail.
   */
  public async verifyEmail(token: string) {
    return await this.withIdempotency(
      'auth:verify-email',
      `verifyEmail:${token}`,
      { token },
      () => this.verifyEmailProvider.verifyEmail(token),
    );
  }

  public async resendVerification(email: string, idempotencyKey?: string) {
    return await this.withIdempotency(
      'auth:resend-verification',
      idempotencyKey,
      { email },
      () => this.resendVerificationInternal(email),
    );
  }

  private async resendVerificationInternal(email: string) {
    const user = await this.usersRepository.findOne({
      where: { email },
      withDeleted: false,
    });

    if (user && !user.emailVerified) {
      try {
        await this.verifyEmailProvider.issueVerificationToken(user);

        await this.auditService.log({
          entityName: 'VerificationToken',
          entityId: user.id,
          action: AuditAction.RESEND_VERIFICATION,
          performedById: user.id,
          performedByEmail: user.email,
        });
      } catch (error) {
        this.logger.error(
          `Failed to reissue verification token for ${email}: ${
            error instanceof Error ? error.message : error
          }`,
        );
      }
    }

    return {
      status: 'ok',
      message:
        'If that email belongs to an unverified account, a new verification email has been sent.',
    };
  }

  public async RefreshToken(
    refreshTokendto: RefreshTokenDto,
    userAgent?: string,
    idempotencyKey?: string,
  ) {
    return await this.withIdempotency(
      'auth:refresh-token',
      idempotencyKey,
      { dto: refreshTokendto, userAgent },
      () => this.refreshTokenProvider.refreshToken(refreshTokendto, userAgent),
    );
  }

  public async logout(refreshTokendto: RefreshTokenDto, idempotencyKey?: string) {
    return await this.withIdempotency(
      'auth:logout',
      idempotencyKey,
      refreshTokendto,
      () => this.refreshTokenProvider.logout(refreshTokendto),
    );
  }

  public async logoutAll(userId: number, idempotencyKey?: string) {
    return await this.withIdempotency(
      'auth:logout-all',
      idempotencyKey,
      { userId },
      () => this.refreshTokenProvider.logoutAll(userId),
    );
  }

  public async requestPasswordReset(email: string, idempotencyKey?: string) {
    if (!this.passwordResetProvider) {
      throw new Error('PasswordResetProvider is not configured');
    }
    return await this.withIdempotency(
      'auth:reset-password',
      idempotencyKey,
      { email },
      () => this.passwordResetProvider!.requestReset(email),
    );
  }

  public async confirmPasswordReset(token: string, password: string) {
    if (!this.passwordResetProvider) {
      throw new Error('PasswordResetProvider is not configured');
    }
    return await this.passwordResetProvider.confirmReset(token, password);
  }
}
