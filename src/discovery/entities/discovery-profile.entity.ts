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

export const MIN_AGE = 18;
export const MAX_AGE = 120;

export const DISCOVERY_GENDERS = ['female', 'male', 'non_binary'] as const;
export type DiscoveryGender = (typeof DISCOVERY_GENDERS)[number];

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

  /** Null means the profile has not declared a gender and matches no gender filter. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  gender?: DiscoveryGender | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp with time zone' })
  updatedAt!: Date;
}
