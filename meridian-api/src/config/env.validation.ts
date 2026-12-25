import * as Joi from 'joi';

export const envValidationSchema = Joi.object({
  NODE_ENV: Joi.string()
    .valid('development', 'production', 'test')
    .default('development'),

  PORT: Joi.number().integer().min(1).max(65535).default(3000),

  ALLOWED_ORIGINS: Joi.string().optional().allow(''),

  // Railway-style single connection URL (optional; takes precedence over individual vars)
  DATABASE_URL: Joi.string().uri().optional(),

  // Individual Postgres vars (required when DATABASE_URL is absent)
  POSTGRES_HOST: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.string().required(),
  }),
  POSTGRES_PORT: Joi.number().integer().min(1).max(65535).default(5432),
  POSTGRES_USER: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.string().required(),
  }),
  POSTGRES_PASSWORD: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.string().required(),
  }),
  POSTGRES_DB: Joi.string().when('DATABASE_URL', {
    is: Joi.exist(),
    then: Joi.optional(),
    otherwise: Joi.string().required(),
  }),
  POSTGRES_SYNC: Joi.string()
    .valid('true', 'false')
    .default('false')
    .when('NODE_ENV', {
      is: 'production',
      then: Joi.string().valid('false').messages({
        'any.only': 'POSTGRES_SYNC must be false in production',
      }),
    }),
  POSTGRES_LOAD: Joi.string().valid('true', 'false').default('true'),

  // Database TLS
  DATABASE_CA_CERT: Joi.string().optional().allow(''),
  DATABASE_SSL_INSECURE: Joi.boolean().default(false).when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().valid(false).messages({
      'any.only': 'DATABASE_SSL_INSECURE cannot be enabled in production',
    }),
  }),

  // JWT
  JWT_SECRET: Joi.string().min(32).required(),
  JWT_TOKEN_AUDIENCE: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().optional().allow(''),
  }),
  JWT_TOKEN_ISSUER: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().optional().allow(''),
  }),
  JWT_ACCESS_TOKEN_TTL: Joi.number().integer().min(60).max(86400).default(900),
  JWT_REFRESH_TOKEN_TTL: Joi.number()
    .integer()
    .min(3600)
    .max(2592000)
    .default(604800),

  // Email verification
  VERIFICATION_TOKEN_TTL_HOURS: Joi.number().integer().positive().default(24),

  // RBAC (issue #632): global kill-switch for the RbacGuard.
  RBAC_ENABLED: Joi.boolean().default(true).when('NODE_ENV', {
    is: 'production',
    then: Joi.boolean().valid(true).messages({
      'any.only': 'RBAC_ENABLED cannot be disabled in production',
    }),
  }),

  // Application
  APP_URL: Joi.string().uri().default('http://localhost:3000'),

  // File upload
  STORAGE_PROVIDER: Joi.string().valid('local', 's3').default('local'),
  UPLOAD_MAX_SIZE_MB: Joi.number().positive().default(5),
  UPLOAD_S3_BUCKET: Joi.string().optional().allow(''),
  UPLOAD_S3_REGION: Joi.string().optional().allow(''),
  UPLOAD_S3_ACCESS_KEY_ID: Joi.string().optional().allow(''),
  UPLOAD_S3_SECRET_ACCESS_KEY: Joi.string().optional().allow(''),

  // Mail
  MAIL_HOST: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().optional().allow(''),
  }),
  MAIL_PORT: Joi.number().integer().min(1).max(65535).when('NODE_ENV', {
    is: 'production',
    then: Joi.number().integer().min(1).max(65535).required(),
    otherwise: Joi.number().integer().min(1).max(65535).optional(),
  }),
  SMTP_USERNAME: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().optional().allow(''),
  }),
  SMTP_PASSWORD: Joi.string().when('NODE_ENV', {
    is: 'production',
    then: Joi.string().min(1).required(),
    otherwise: Joi.string().optional().allow(''),
  }),

  // Redis (issue #647): sliding-window rate limiter.
  REDIS_URL: Joi.string().uri().optional().allow(''),
  RATE_LIMIT_ENABLED: Joi.boolean().default(true),
  RATE_LIMIT_WINDOW_MS: Joi.number()
    .integer()
    .min(1000)
    .max(3600000)
    .default(60000),
  RATE_LIMIT_READ_LIMIT: Joi.number().integer().min(1).max(1000).default(100),
  RATE_LIMIT_WRITE_LIMIT: Joi.number().integer().min(1).max(1000).default(20),
  RATE_LIMIT_AUTH_MULTIPLIER: Joi.number().min(1).max(100).default(3),
  RATE_LIMIT_ABUSE_THRESHOLD: Joi.number()
    .integer()
    .min(1)
    .max(1000)
    .default(5),
  RATE_LIMIT_ABUSE_WINDOW_MS: Joi.number()
    .integer()
    .min(1000)
    .max(3600000)
    .default(60000),
  RATE_LIMIT_ABUSE_FACTOR: Joi.number().min(0.1).max(1).default(0.5),

  // Envelope encryption (issue #631)
  ENCRYPTION_KEK_BASE64: Joi.string().optional().allow(''),
  ENCRYPTION_KEK_PREVIOUS_BASE64: Joi.string().optional().allow(''),
  ENCRYPTION_KEK_URL: Joi.string().uri().optional().allow(''),

  // Contract-event ingestion (issue #1866). Empty SOROBAN_RPC_URL falls back
  // to the public testnet endpoint; empty EVENT_CONTRACT_IDS ingests every
  // contract event the RPC server returns.
  SOROBAN_RPC_URL: Joi.string().uri().optional().allow(''),
  EVENT_CONTRACT_IDS: Joi.string().optional().allow(''),
  EVENT_POLL_INTERVAL_MS: Joi.number()
    .integer()
    .min(1000)
    .max(3600000)
    .default(30000),
  EVENT_POLL_LEASE_MS: Joi.number()
    .integer()
    .min(1000)
    .max(600000)
    .default(60000),

  // Webhook delivery retries (issue #1866).
  WEBHOOK_MAX_DELIVERY_ATTEMPTS: Joi.number()
    .integer()
    .min(1)
    .max(20)
    .default(5),
  WEBHOOK_RETRY_BASE_MS: Joi.number()
    .integer()
    .min(100)
    .max(60000)
    .default(1000),
  WEBHOOK_RETRY_MAX_MS: Joi.number()
    .integer()
    .min(1000)
    .max(3600000)
    .default(60000),
}).custom((value, helpers) => {
  const hasKek =
    Boolean(value.ENCRYPTION_KEK_BASE64) || Boolean(value.ENCRYPTION_KEK_URL);
  if (value.NODE_ENV === 'production' && !hasKek) {
    return helpers.error('any.custom', {
      message:
        'ENCRYPTION_KEK_BASE64 or ENCRYPTION_KEK_URL is required in production (envelope encryption, issue #631)',
    });
  }
  return value;
}, 'envelope-encryption-kek-required');
