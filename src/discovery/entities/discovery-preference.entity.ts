import {
  Column,
  CreateDateColumn,
  Entity,
  JoinColumn,
  OneToOne,
  PrimaryGeneratedColumn,
  UpdateDateColumn,
} from 'typeorm';
import { User } from '../../users/entities/user.entity';
import { DiscoveryGender, MIN_AGE } from './discovery-profile.entity';

/**
 * A user's discovery filters. Applied by default to the discovery cards query;
 * request parameters override them for a single call. Users without a row use
 * the defaults (age from MIN_AGE, no other filters).
 */
@Entity('discovery_preferences')
export class DiscoveryPreference {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'user_id', type: 'uuid', unique: true })
  userId!: string;

  @OneToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user!: User;

  @Column({ name: 'age_min', type: 'int', default: MIN_AGE })
  ageMin!: number;

  @Column({ name: 'age_max', type: 'int', nullable: true })
  ageMax?: number | null;

  @Column({ name: 'max_distance', type: 'double precision', nullable: true })
  maxDistance?: number | null;

  /** Null means any gender. */
  @Column({ type: 'varchar', length: 20, nullable: true })
  gender?: DiscoveryGender | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamp with time zone' })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'timestamp with time zone' })
  updatedAt!: Date;
}
