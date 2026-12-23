import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';

export type AuthIdempotencyStatus = 'in_progress' | 'completed';

@Entity('auth_idempotency_keys')
export class AuthIdempotencyRecord {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Index('uq_auth_idempotency_scoped_key', { unique: true })
  @Column({ type: 'varchar' })
  scopedKey: string;

  @Column({ type: 'varchar' })
  requestHash: string;

  @Column({ type: 'varchar' })
  status: AuthIdempotencyStatus;

  @Column({ type: 'jsonb', nullable: true })
  responseBody: unknown | null;

  @Column({ type: 'int', nullable: true })
  statusCode: number | null;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'int', default: 1 })
  version: number;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
