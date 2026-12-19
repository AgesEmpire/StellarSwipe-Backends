import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from 'typeorm';

/**
 * A wallet sign-in challenge issued by POST /auth/challenge (#1613, #1614).
 *
 * - Bound to one account and one Stellar network (`networkId` is the SHA-256
 *   of the network passphrase), so a signature produced for one network can
 *   never be redeemed on another.
 * - Single use: verification sets `consumedAt` with a conditional UPDATE
 *   (`consumed_at IS NULL AND expires_at > now`), so two concurrent
 *   verifications can't both succeed and an expired challenge can't be used.
 * - Expired rows are removed by WalletChallengeCleanupService in bounded
 *   batches.
 */
@Entity('wallet_auth_challenges')
@Index('IDX_wallet_auth_challenges_expires_at', ['expiresAt'])
@Index('IDX_wallet_auth_challenges_lookup', ['publicKey', 'networkId', 'nonce'])
export class WalletAuthChallenge {
  @PrimaryGeneratedColumn('uuid')
  id!: string;

  @Column({ name: 'public_key', type: 'varchar', length: 56 })
  publicKey!: string;

  /** Random 32-byte hex value embedded in the signed message. */
  @Index('UQ_wallet_auth_challenges_nonce', { unique: true })
  @Column({ type: 'varchar', length: 64 })
  nonce!: string;

  @Column({ name: 'network_name', type: 'varchar', length: 32 })
  networkName!: string;

  @Column({ name: 'network_passphrase', type: 'varchar', length: 255 })
  networkPassphrase!: string;

  /** Hex SHA-256 of the network passphrase. */
  @Column({ name: 'network_id', type: 'varchar', length: 64 })
  networkId!: string;

  /** The exact message the wallet must sign. */
  @Column({ type: 'text' })
  message!: string;

  @Column({ name: 'issued_at', type: 'timestamptz' })
  issuedAt!: Date;

  @Column({ name: 'expires_at', type: 'timestamptz' })
  expiresAt!: Date;

  @Column({ name: 'consumed_at', type: 'timestamptz', nullable: true })
  consumedAt!: Date | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt!: Date;
}
