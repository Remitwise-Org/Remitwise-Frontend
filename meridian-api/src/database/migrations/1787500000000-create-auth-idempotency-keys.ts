import { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateAuthIdempotencyKeys1787500000000
  implements MigrationInterface
{
  name = 'CreateAuthIdempotencyKeys1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "auth_idempotency_keys" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "scopedKey" character varying NOT NULL,
        "requestHash" character varying NOT NULL,
        "status" character varying NOT NULL,
        "responseBody" jsonb,
        "statusCode" integer,
        "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL,
        "version" integer NOT NULL DEFAULT 1,
        "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_auth_idempotency_keys_id" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_auth_idempotency_scoped_key"
      ON "auth_idempotency_keys" ("scopedKey")
    `);
    await queryRunner.query(`
      CREATE INDEX IF NOT EXISTS "idx_auth_idempotency_expires_at"
      ON "auth_idempotency_keys" ("expiresAt")
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS "idx_auth_idempotency_expires_at"`);
    await queryRunner.query(`DROP INDEX IF EXISTS "uq_auth_idempotency_scoped_key"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "auth_idempotency_keys"`);
  }
}
