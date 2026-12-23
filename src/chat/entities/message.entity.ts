import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { Match } from '../../matches/entities/match.entity';
import { User } from '../../users/entities/user.entity';

@Entity('messages')
@Index('IDX_messages_match_created', ['matchId', 'createdAt', 'id'])
export class Message {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'match_id', type: 'uuid' })
  matchId!: string;

  @ManyToOne(() => Match, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'match_id' })
  match?: Match;

  @Column({ name: 'sender_id', type: 'uuid' })
  senderId!: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'sender_id' })
  sender?: User;

  @Column({ type: 'text' })
  content!: string;

  /** Millisecond precision so pagination cursors (JS dates) match it exactly. */
  @CreateDateColumn({
    name: 'created_at',
    type: 'timestamp with time zone',
    precision: 3,
  })
  createdAt!: Date;

  /** Set when the author deletes the message; the content is replaced with a placeholder. */
  @Column({
    name: 'deleted_at',
    type: 'timestamp with time zone',
    precision: 3,
    nullable: true,
  })
  deletedAt!: Date | null;

  /** When the recipient first opened the conversation with this message in it. */
  @Column({
    name: 'read_at',
    type: 'timestamp with time zone',
    precision: 3,
    nullable: true,
  })
  readAt!: Date | null;
}
