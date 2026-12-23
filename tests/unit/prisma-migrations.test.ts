// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

/**
 * Guards against `prisma/schema.prisma` and `prisma/migrations/` drifting
 * apart: a database built with `prisma migrate deploy` must contain every
 * model the app uses.
 */

const rootDir = path.resolve(__dirname, '..', '..');
const migrationsDir = path.join(rootDir, 'prisma', 'migrations');
const schemaPath = path.join(rootDir, 'prisma', 'schema.prisma');
const prismaCli = path.join(rootDir, 'node_modules', 'prisma', 'build', 'index.js');

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'remitwise-prisma-'));
  tempDirs.push(dir);
  return dir;
}

function sqliteUrl(file: string): string {
  // Prisma expects `file:` followed by a path; forward slashes work on every OS.
  return `file:${file.split(path.sep).join('/')}`;
}

function migrateDiff(schemaFile: string) {
  const shadowDb = path.join(makeTempDir(), 'shadow.db');
  return spawnSync(
    process.execPath,
    [
      prismaCli,
      'migrate',
      'diff',
      '--from-migrations',
      migrationsDir,
      '--to-schema-datamodel',
      schemaFile,
      '--shadow-database-url',
      sqliteUrl(shadowDb),
      '--exit-code',
    ],
    {
      cwd: rootDir,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: sqliteUrl(shadowDb) },
      timeout: 120_000,
    },
  );
}

afterAll(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('prisma migrations', () => {
  it('match schema.prisma exactly (prisma migrate diff reports no changes)', () => {
    const result = migrateDiff(schemaPath);

    // --exit-code: 0 = no difference, 2 = difference, 1 = error.
    expect(
      result.status,
      `prisma migrate diff found drift or failed:\n${result.stdout}\n${result.stderr}`,
    ).toBe(0);
  }, 120_000);

  it('fail the check when a model is added to the schema without a migration', () => {
    const dir = makeTempDir();
    const driftedSchema = path.join(dir, 'schema.prisma');
    copyFileSync(schemaPath, driftedSchema);
    writeFileSync(
      driftedSchema,
      `${readFileSync(driftedSchema, 'utf8')}\nmodel DriftProbe {\n  id String @id\n}\n`,
    );

    const result = migrateDiff(driftedSchema);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(2);
    expect(result.stdout).toContain('DriftProbe');
  }, 120_000);
});
