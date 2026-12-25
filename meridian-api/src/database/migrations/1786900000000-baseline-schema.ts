import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Baseline schema migration for meridian-api (issue #1865).
 *
 * Creates the core tables, enums, indexes, foreign keys, and join tables
 * expected by the incremental migrations that follow (1787000000000+).
 *
 * Tables created by later migrations are intentionally omitted here:
 * - `data_encryption_keys` (1787000000000-add-envelope-encryption.ts)
 * - `audit_storage_checkpoint` (1787400000000-audit-storage-compat.ts)
 * - `event_cursors`, `webhook_deliveries` (1787500000000-add-event-ingestion-state.ts)
 * - `auth_idempotency_keys` (1787500000000-create-auth-idempotency-keys.ts)
 *
 * All statements use `IF NOT EXISTS` / duplicate-object guards so the
 * migration is safe on databases where some objects already exist.
 */
export class BaselineSchema1786900000000 implements MigrationInterface {
  name = 'BaselineSchema1786900000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

    // Enums
    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "post_posttype_enum" AS ENUM ('story', 'post', 'series', 'page');
      EXCEPTION
        WHEN duplicate_object THEN NULL;
      END $$;
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "post_poststatus_enum" AS ENUM ('draft', 'scheduled', 'review', 'Pusblish');
      EXCEPTION
        WHEN duplicate_object THEN NULL;
      END $$;
    `);

    await queryRunner.query(`
      DO $$ BEGIN
        CREATE TYPE "audit_logs_action_enum" AS ENUM (
          'CREATE',
          'READ',
          'UPDATE',
          'DELETE',
          'CONTRACT_EVENT',
          'AUTHORIZATION_GRANTED',
          'AUTHORIZATION_DENIED',
          'SIGN_IN',
          'REFRESH',
          'LOGOUT',
          'LOGOUT_ALL',
          'VERIFY_EMAIL',
          'ISSUE_VERIFICATION_TOKEN',
          'RESEND_VERIFICATION'
        );
      EXCEPTION
        WHEN duplicate_object THEN NULL;
      END $$;
    `);

    // users
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "users" (
        "id" SERIAL NOT NULL,
        "firstName" character varying(100) NOT NULL,
        "lastName" character varying(100) NOT NULL,
        "email" character varying NOT NULL,
        "password" character varying NOT NULL,
        "deletedAt" TIMESTAMP,
        "emailVerified" boolean NOT NULL DEFAULT false,
        "role" character varying(32) NOT NULL DEFAULT 'user',
        "emailVerificationToken" character varying,
        "emailVerificationExpires" TIMESTAMP,
        "dataEncryptionKeyId" uuid,
        "encryptedData" text,
        CONSTRAINT "UQ_users_email" UNIQUE ("email"),
        CONSTRAINT "PK_users" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_users_email" ON "users" ("email")`,
    );

    // tag
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "tag" (
        "id" SERIAL NOT NULL,
        "name" character varying(256) NOT NULL,
        "slug" character varying(512) NOT NULL,
        "description" text,
        "schema" text,
        "featuredImage" character varying(1024),
        "createDate" TIMESTAMP NOT NULL DEFAULT now(),
        "updateDate" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        CONSTRAINT "UQ_tag_name" UNIQUE ("name"),
        CONSTRAINT "UQ_tag_slug" UNIQUE ("slug"),
        CONSTRAINT "PK_tag" PRIMARY KEY ("id")
      )
    `);

    // post
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "post" (
        "id" SERIAL NOT NULL,
        "title" character varying NOT NULL,
        "postType" "post_posttype_enum" NOT NULL DEFAULT 'story',
        "postStatus" "post_poststatus_enum" NOT NULL DEFAULT 'draft',
        "content" character varying NOT NULL,
        "imageUrl" character varying,
        "publishedDate" TIMESTAMP NOT NULL DEFAULT now(),
        "deletedAt" TIMESTAMP,
        "authorId" integer,
        CONSTRAINT "PK_post" PRIMARY KEY ("id"),
        CONSTRAINT "FK_post_authorId_users" FOREIGN KEY ("authorId")
          REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_post_author_type_status" ON "post" ("authorId", "postType", "postStatus")`,
    );

    // meta_option
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "meta_option" (
        "id" SERIAL NOT NULL,
        "metaValue" json NOT NULL,
        "createDate" TIMESTAMP NOT NULL DEFAULT now(),
        "updateDate" TIMESTAMP NOT NULL DEFAULT now(),
        "postId" integer,
        CONSTRAINT "REL_meta_option_postId" UNIQUE ("postId"),
        CONSTRAINT "PK_meta_option" PRIMARY KEY ("id"),
        CONSTRAINT "FK_meta_option_postId_post" FOREIGN KEY ("postId")
          REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE NO ACTION
      )
    `);

    // post_tags_tag (many-to-many join table between post and tag)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "post_tags_tag" (
        "postId" integer NOT NULL,
        "tagId" integer NOT NULL,
        CONSTRAINT "PK_post_tags_tag" PRIMARY KEY ("postId", "tagId"),
        CONSTRAINT "FK_post_tags_tag_postId" FOREIGN KEY ("postId")
          REFERENCES "post"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "FK_post_tags_tag_tagId" FOREIGN KEY ("tagId")
          REFERENCES "tag"("id") ON DELETE CASCADE ON UPDATE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_post_tags_tag_postId" ON "post_tags_tag" ("postId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_post_tags_tag_tagId" ON "post_tags_tag" ("tagId")`,
    );

    // tweet
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "tweet" (
        "id" SERIAL NOT NULL,
        "text" text,
        "image" text,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "userId" integer,
        CONSTRAINT "PK_tweet" PRIMARY KEY ("id"),
        CONSTRAINT "FK_tweet_userId_users" FOREIGN KEY ("userId")
          REFERENCES "users"("id") ON DELETE NO ACTION ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_tweet_userId" ON "tweet" ("userId")`,
    );

    // upload
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "upload" (
        "id" SERIAL NOT NULL,
        "contentHash" character varying(64) NOT NULL,
        "url" character varying(1024) NOT NULL,
        "originalName" character varying(256) NOT NULL,
        "mimeType" character varying(128) NOT NULL,
        "size" integer NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_upload_contentHash" UNIQUE ("contentHash"),
        CONSTRAINT "PK_upload" PRIMARY KEY ("id")
      )
    `);

    // refresh_token
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "refresh_token" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "jti" character varying NOT NULL,
        "userId" integer NOT NULL,
        "tokenHash" character varying NOT NULL,
        "expiresAt" TIMESTAMP NOT NULL,
        "revokedAt" TIMESTAMP,
        "userAgent" character varying,
        "dataEncryptionKeyId" uuid,
        "encryptedData" text,
        CONSTRAINT "UQ_refresh_token_jti" UNIQUE ("jti"),
        CONSTRAINT "PK_refresh_token" PRIMARY KEY ("id")
      )
    `);

    // webhooks (ownerId, secretHash, and FK_webhooks_ownerId_users_id are added
    // by 1787500000000-secure-webhook-ownership.ts)
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "webhooks" (
        "id" uuid NOT NULL DEFAULT gen_random_uuid(),
        "url" character varying(255) NOT NULL,
        "contract" character varying(100),
        "action" character varying(100),
        "address" character varying(255),
        "secret" character varying(128),
        "dataEncryptionKeyId" uuid,
        "encryptedData" text,
        "isActive" boolean NOT NULL DEFAULT true,
        "failureCount" integer NOT NULL DEFAULT 0,
        "lastTriggeredAt" TIMESTAMP,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "updatedAt" TIMESTAMP NOT NULL DEFAULT now(),
        "version" integer NOT NULL DEFAULT 1,
        CONSTRAINT "PK_webhooks" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_webhooks_address_contract" ON "webhooks" ("address", "contract")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_webhooks_isActive" ON "webhooks" ("isActive")`,
    );

    // audit_logs
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "audit_logs" (
        "id" SERIAL NOT NULL,
        "entityName" character varying(100) NOT NULL,
        "entityId" character varying(255),
        "action" "audit_logs_action_enum" NOT NULL,
        "performedById" integer,
        "performedByEmail" character varying(255),
        "previousValues" json,
        "newValues" json,
        "ipAddress" character varying(45),
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        "txHash" character varying(128),
        "contract" character varying(100),
        "contractAction" character varying(100),
        "blockNumber" bigint,
        "previousHash" character varying(128),
        "chainHash" character varying(128),
        "stateRoot" character varying(128),
        "rawEvent" json,
        "participantAddress" character varying(255),
        "contributionXp" integer NOT NULL DEFAULT 0,
        "epochNumber" integer,
        "correlationId" character varying(64),
        "schemaVersion" integer,
        CONSTRAINT "UQ_audit_logs_txHash" UNIQUE ("txHash"),
        CONSTRAINT "PK_audit_logs" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_entityName_entityId" ON "audit_logs" ("entityName", "entityId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_performedById" ON "audit_logs" ("performedById")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_txHash" ON "audit_logs" ("txHash")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_contract_contractAction" ON "audit_logs" ("contract", "contractAction")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_blockNumber" ON "audit_logs" ("blockNumber")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_correlationId" ON "audit_logs" ("correlationId")`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS "IDX_audit_logs_schemaVersion" ON "audit_logs" ("schemaVersion")`,
    );

    // leaderboard_epochs
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS "leaderboard_epochs" (
        "id" SERIAL NOT NULL,
        "epoch" integer NOT NULL,
        "merkleRoot" character varying(128) NOT NULL,
        "actionCount" integer NOT NULL DEFAULT 0,
        "hashVersion" integer NOT NULL DEFAULT 1,
        "startedAt" TIMESTAMP NOT NULL,
        "endedAt" TIMESTAMP NOT NULL,
        "createdAt" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "UQ_leaderboard_epochs_epoch" UNIQUE ("epoch"),
        CONSTRAINT "UQ_leaderboard_epochs_merkleRoot" UNIQUE ("merkleRoot"),
        CONSTRAINT "PK_leaderboard_epochs" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS "IDX_leaderboard_epochs_epoch" ON "leaderboard_epochs" ("epoch")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS "leaderboard_epochs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "audit_logs"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "webhooks"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "refresh_token"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "upload"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tweet"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "post_tags_tag"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "meta_option"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "post"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "tag"`);
    await queryRunner.query(`DROP TABLE IF EXISTS "users"`);

    await queryRunner.query(`DROP TYPE IF EXISTS "audit_logs_action_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "post_poststatus_enum"`);
    await queryRunner.query(`DROP TYPE IF EXISTS "post_posttype_enum"`);
  }
}
