import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';

/** Predefined interest tag. Rows are seeded by migration. */
@Entity('interests')
export class Interest {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ type: 'varchar', length: 50, unique: true })
  slug!: string;

  @Column({ type: 'varchar', length: 50 })
  name!: string;
}
