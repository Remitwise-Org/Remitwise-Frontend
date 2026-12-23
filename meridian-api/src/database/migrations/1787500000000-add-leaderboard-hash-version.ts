import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Leaderboard Merkle proofs (issue #1871): records the hash scheme used to
 * build each epoch root.
 *
 * Existing rows default to version 1 (legacy FNV-1a) so they are never
 * mistaken for SHA-256-verified roots. The proof service recomputes a legacy
 * epoch root with SHA-256 (version 2) when that epoch is read.
 */
export class AddLeaderboardHashVersion1787500000000 implements MigrationInterface {
  name = 'AddLeaderboardHashVersion1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "leaderboard_epochs" ADD COLUMN IF NOT EXISTS "hashVersion" integer NOT NULL DEFAULT 1`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "leaderboard_epochs" DROP COLUMN IF EXISTS "hashVersion"`,
    );
  }
}
