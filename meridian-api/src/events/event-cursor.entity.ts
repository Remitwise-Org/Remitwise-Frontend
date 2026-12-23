import {
  Column,
  Entity,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';

/** Stream name used for the contract-event ingestion cursor. */
export const CONTRACT_EVENT_STREAM = 'contract-events';

/**
 * Durable ingestion position for a contract-event stream (issue #1866).
 *
 * `lastLedger`/`pagingToken` let a restarted (or rescaled) replica resume where
 * the previous one stopped instead of re-ingesting from genesis. `leaseOwner`/
 * `leaseExpiresAt` implement a polling lease so only one replica polls at a
 * time; the lease expires so a crashed replica cannot block ingestion forever.
 */
@Entity('event_cursors')
export class EventCursor {
  @PrimaryColumn({ type: 'varchar', length: 100 })
  streamName: string;

  /** Last fully ingested ledger for this stream. */
  @Column({ type: 'int', default: 0 })
  lastLedger: number;

  /** RPC paging token of the last ingested page, when the provider returns one. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  pagingToken: string | null;

  /** Identifier (host:pid) of the replica currently holding the poll lease. */
  @Column({ type: 'varchar', length: 255, nullable: true })
  leaseOwner: string | null;

  /** When the current lease expires and another replica may take over. */
  @Column({ type: 'timestamp', nullable: true })
  leaseExpiresAt: Date | null;

  @UpdateDateColumn()
  updatedAt: Date;
}
