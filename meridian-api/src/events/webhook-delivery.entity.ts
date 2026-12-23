import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'failed';

/**
 * One webhook delivery attempt with its retry state (issue #1866).
 *
 * A row is created per (event, webhook) pair when a contract event is
 * ingested. Delivery failures are retried on an exponential backoff schedule
 * (`nextAttemptAt`) until `attempts` reaches the configured cap, after which
 * the row is marked `failed` and the terminal failure is audited.
 */
@Entity('webhook_deliveries')
@Index(['status', 'nextAttemptAt'])
@Index(['webhookId'])
export class WebhookDelivery {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  webhookId: string;

  /** JSON body sent to the webhook (also used for the HMAC signature). */
  @Column({ type: 'jsonb' })
  payload: Record<string, unknown>;

  @Column({ type: 'varchar', length: 32, default: 'pending' })
  status: WebhookDeliveryStatus;

  /** Number of failed attempts so far. */
  @Column({ type: 'int', default: 0 })
  attempts: number;

  /** Earliest time of the next attempt; null once delivered or failed. */
  @Column({ type: 'timestamp', nullable: true })
  nextAttemptAt: Date | null;

  @Column({ type: 'text', nullable: true })
  lastError: string | null;

  @CreateDateColumn()
  createdAt: Date;

  @UpdateDateColumn()
  updatedAt: Date;
}
