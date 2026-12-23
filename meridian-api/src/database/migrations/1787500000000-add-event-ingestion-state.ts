import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * #1866: durable contract-event ingestion state.
 *
 * - `event_cursors`: ingestion position per stream plus the polling lease.
 * - `webhook_deliveries`: one row per webhook delivery with its retry state.
 */
export class AddEventIngestionState1787500000000 implements MigrationInterface {
  name = 'AddEventIngestionState1787500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "event_cursors" (
        "streamName" varchar(100) NOT NULL,
        "lastLedger" int NOT NULL DEFAULT 0,
        "pagingToken" varchar(255),
        "leaseOwner" varchar(255),
        "leaseExpiresAt" timestamp,
        "updatedAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "PK_event_cursors" PRIMARY KEY ("streamName")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "webhook_deliveries" (
        "id" uuid NOT NULL,
        "webhookId" uuid NOT NULL,
        "payload" jsonb NOT NULL,
        "status" varchar(32) NOT NULL DEFAULT 'pending',
        "attempts" int NOT NULL DEFAULT 0,
        "nextAttemptAt" timestamp,
        "lastError" text,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now(),
        CONSTRAINT "PK_webhook_deliveries" PRIMARY KEY ("id")
      )
    `);

    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_webhook_deliveries_status_next" ON "webhook_deliveries" ("status", "nextAttemptAt")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_webhook_deliveries_webhook" ON "webhook_deliveries" ("webhookId")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_webhook_deliveries_webhook"`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "IDX_webhook_deliveries_status_next"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "webhook_deliveries"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "event_cursors"`);
  }
}
