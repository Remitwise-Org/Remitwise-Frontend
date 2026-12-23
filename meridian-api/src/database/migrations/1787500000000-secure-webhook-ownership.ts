import { MigrationInterface, QueryRunner } from 'typeorm';

export class SecureWebhookOwnership1787500000000 implements MigrationInterface {
  name = 'SecureWebhookOwnership1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "ownerId" integer`,
    );
    await queryRunner.query(
      `ALTER TABLE "webhooks" ADD COLUMN IF NOT EXISTS "secretHash" character varying(64)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_webhooks_ownerId" ON "webhooks" ("ownerId")`,
    );
    await queryRunner.query(
      `ALTER TABLE "webhooks" ADD CONSTRAINT "FK_webhooks_ownerId_users_id" FOREIGN KEY ("ownerId") REFERENCES "users"("id") ON DELETE CASCADE`,
    );
    // Historical registrations have no trustworthy owner and must stop delivering.
    await queryRunner.query(
      `UPDATE "webhooks" SET "isActive" = false WHERE "ownerId" IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "webhooks" DROP CONSTRAINT IF EXISTS "FK_webhooks_ownerId_users_id"`,
    );
    await queryRunner.query(`DROP INDEX IF EXISTS "IDX_webhooks_ownerId"`);
    await queryRunner.query(
      `ALTER TABLE "webhooks" DROP COLUMN IF EXISTS "secretHash"`,
    );
    await queryRunner.query(
      `ALTER TABLE "webhooks" DROP COLUMN IF EXISTS "ownerId"`,
    );
  }
}
