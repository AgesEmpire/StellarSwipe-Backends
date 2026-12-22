import { Entity, Index, PrimaryColumn } from 'typeorm';

@Entity('user_interests')
export class UserInterest {
  @PrimaryColumn({ name: 'user_id', type: 'uuid' })
  userId!: string;

  @Index('idx_user_interests_interest_id')
  @PrimaryColumn({ name: 'interest_id', type: 'uuid' })
  interestId!: string;
}
