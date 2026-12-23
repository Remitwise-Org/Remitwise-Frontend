import { envValidationSchema } from './env.validation';

describe('envValidationSchema', () => {
  const baseProd = {
    NODE_ENV: 'production',
    DATABASE_URL: 'postgresql://user:pass@db.example.com:5432/meridian',
    JWT_SECRET: 'a-very-strong-secret-that-is-at-least-32-chars',
    JWT_TOKEN_AUDIENCE: 'meridian-api',
    JWT_TOKEN_ISSUER: 'meridian-api',
    MAIL_HOST: 'smtp.example.com',
    MAIL_PORT: 587,
    SMTP_USERNAME: 'mailer',
    SMTP_PASSWORD: 'mail-pass',
    ENCRYPTION_KEK_BASE64: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
  };

  it('accepts a valid production config', () => {
    const { error, value } = envValidationSchema.validate(baseProd, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeUndefined();
    expect(value.POSTGRES_SYNC).toBe('false');
    expect(value.RBAC_ENABLED).toBe(true);
  });

  it('rejects production config without JWT_SECRET', () => {
    const { JWT_SECRET, ...rest } = baseProd;
    const { error } = envValidationSchema.validate(rest, {
      allowUnknown: true,
      abortEarly: false,
    });
    expect(error).toBeDefined();
    expect(error?.message).toContain('JWT_SECRET');
  });

  it('rejects weak JWT_SECRET in production', () => {
    const { error } = envValidationSchema.validate(
      { ...baseProd, JWT_SECRET: 'short' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error?.message).toContain('JWT_SECRET');
  });

  it('rejects POSTGRES_SYNC=true in production', () => {
    const { error } = envValidationSchema.validate(
      { ...baseProd, POSTGRES_SYNC: 'true' },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error?.message).toMatch(/POSTGRES_SYNC/);
  });

  it('rejects RBAC_ENABLED=false in production', () => {
    const { error } = envValidationSchema.validate(
      { ...baseProd, RBAC_ENABLED: false },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error?.message).toMatch(/RBAC_ENABLED/);
  });

  it('rejects DATABASE_SSL_INSECURE=true in production', () => {
    const { error } = envValidationSchema.validate(
      { ...baseProd, DATABASE_SSL_INSECURE: true },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeDefined();
    expect(error?.message).toMatch(/DATABASE_SSL_INSECURE/);
  });

  it('allows development overrides for optional mail/auth settings', () => {
    const { error, value } = envValidationSchema.validate(
      {
        NODE_ENV: 'development',
        JWT_SECRET: 'a-very-strong-secret-that-is-at-least-32-chars',
        POSTGRES_HOST: 'localhost',
        POSTGRES_USER: 'postgres',
        POSTGRES_PASSWORD: 'password',
        POSTGRES_DB: 'meridian',
      },
      { allowUnknown: true, abortEarly: false },
    );
    expect(error).toBeUndefined();
    expect(value.NODE_ENV).toBe('development');
    expect(value.POSTGRES_SYNC).toBe('false');
  });
});
