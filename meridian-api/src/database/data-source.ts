import 'reflect-metadata';
import { config as loadDotenv } from 'dotenv';
import { DataSource } from 'typeorm';

// Load the same env file the Nest app uses so the CLI (migration:run etc.)
// sees identical configuration.
loadDotenv({ path: `.env.${process.env.NODE_ENV || 'development'}` });

const databaseUrl = process.env.DATABASE_URL;
const nodeEnv = process.env.NODE_ENV || 'development';
const sslInsecure = process.env.DATABASE_SSL_INSECURE === 'true';

if (sslInsecure && nodeEnv === 'production') {
  throw new Error('DATABASE_SSL_INSECURE cannot be enabled in production');
}

const ca = process.env.DATABASE_CA_CERT;
const ssl = databaseUrl
  ? sslInsecure
    ? { rejectUnauthorized: false }
    : { rejectUnauthorized: true, ...(ca ? { ca } : {}) }
  : undefined;

export default new DataSource({
  type: 'postgres',
  ...(databaseUrl
    ? { url: databaseUrl }
    : {
        host: process.env.POSTGRES_HOST || 'localhost',
        port: Number(process.env.POSTGRES_PORT || 5432),
        username: process.env.POSTGRES_USER,
        password: process.env.POSTGRES_PASSWORD,
        database: process.env.POSTGRES_DB,
      }),
  entities: ['src/**/*.entity.ts'],
  migrations: ['src/database/migrations/*.ts'],
  ...(ssl ? { ssl } : {}),
});
