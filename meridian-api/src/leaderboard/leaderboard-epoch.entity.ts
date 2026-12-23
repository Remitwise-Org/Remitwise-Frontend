import {
  Entity,
  Column,
  PrimaryGeneratedColumn,
  CreateDateColumn,
  Index,
} from 'typeorm';

@Entity('leaderboard_epochs')
@Index(['epoch'], { unique: true })
export class LeaderboardEpoch {
  @PrimaryGeneratedColumn()
  id: number;

  @Column({ type: 'int', unique: true })
  epoch: number;

  @Column({ type: 'varchar', length: 128, unique: true })
  merkleRoot: string;

  @Column({ type: 'int', default: 0 })
  actionCount: number;

  /**
   * Merkle hash scheme version. `1` marks legacy FNV-1a epochs; `2` is the
   * SHA-256 scheme. Legacy epochs are recomputed on read by the proof service.
   */
  @Column({ type: 'int', default: 1 })
  hashVersion: number;

  @Column({ type: 'timestamp' })
  startedAt: Date;

  @Column({ type: 'timestamp' })
  endedAt: Date;

  @CreateDateColumn()
  createdAt: Date;
}
