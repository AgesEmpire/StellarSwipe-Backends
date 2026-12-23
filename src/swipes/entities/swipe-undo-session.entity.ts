import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Records that a session has spent its single allowed swipe undo. */
@Entity('swipe_undo_sessions')
export class SwipeUndoSession {
  /** The JWT `sid` claim. One row per session makes a second undo impossible. */
  @PrimaryColumn({ name: 'session_id', type: 'varchar', length: 64 })
  sessionId!: string;

  @Column({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;
}
