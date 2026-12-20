import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';

/** Canonical form of an interest, used for both storage and filtering. */
export function normalizeInterest(interest: string): string {
  return interest.trim().toLowerCase();
}

/**
 * The attributes a user is discovered by. Users without a discovery profile
 * never appear as candidates.
 */
@Entity('discovery_profiles')
export class DiscoveryProfile {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid', unique: true })
  userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  /** Calendar date, `YYYY-MM-DD`. */
  @Index('IDX_discovery_profiles_birth_date')
  @Column({ name: 'birth_date', type: 'date' })
  birthDate!: string;

  @Column({ type: 'double precision', nullable: true })
  latitude?: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude?: number | null;

  @Column({
    type: 'text',
    array: true,
    default: '{}',
    transformer: {
      to: (interests?: string[]) => interests?.map(normalizeInterest),
      from: (interests: string[]) => interests,
    },
  })
  interests!: string[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp with time zone' })
  updatedAt!: Date;
}
