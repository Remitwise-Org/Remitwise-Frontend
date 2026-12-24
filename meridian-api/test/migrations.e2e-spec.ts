process.env.NODE_ENV = 'test';
process.env.POSTGRES_HOST = process.env.POSTGRES_HOST || 'localhost';
process.env.POSTGRES_PORT = process.env.POSTGRES_PORT || '5432';
process.env.POSTGRES_USER = process.env.POSTGRES_USER || 'postgres';
process.env.POSTGRES_PASSWORD = process.env.POSTGRES_PASSWORD || 'password';
process.env.POSTGRES_DB = process.env.POSTGRES_DB || 'meridian';

import * as net from 'net';
import { DataSource } from 'typeorm';

function checkPostgresPort(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port, timeout: 1000 });
    socket.on('connect', () => {
      socket.end();
      resolve(true);
    });
    socket.on('error', () => {
      resolve(false);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

describe('Database Migrations (e2e)', () => {
  let isDbConnected = false;
  let dataSource: DataSource | undefined;

  beforeAll(async () => {
    const host = process.env.POSTGRES_HOST || 'localhost';
    const port = parseInt(process.env.POSTGRES_PORT || '5432', 10);
    isDbConnected = await checkPostgresPort(host, port);

    if (isDbConnected) {
      const mod = await import('./../src/database/data-source');
      dataSource = mod.default;
      if (!dataSource.isInitialized) {
        await dataSource.initialize();
      }
    } else {
      console.warn('Postgres is not running. Skipping migrations E2E test.');
    }
  }, 20000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('runs all migrations from empty state with no pending schema drift', async () => {
    if (!isDbConnected || !dataSource) {
      return; // Skip assertion when Postgres is unreachable
    }

    await dataSource.runMigrations();
    const sqlInMemory = await dataSource.driver.createSchemaBuilder().log();
    expect(sqlInMemory.upQueries).toEqual([]);
  }, 30000);
});
