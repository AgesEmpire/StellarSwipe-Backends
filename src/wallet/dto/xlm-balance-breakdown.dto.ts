import { ApiProperty } from '@nestjs/swagger';

/**
 * The inputs the network reserve requirement was calculated from (#1601).
 *
 * Stellar requires every account to hold
 *   (2 + subentryCount + numSponsoring - numSponsored) * baseReserve
 * XLM that cannot be spent. `baseReserve` is read from the latest closed
 * ledger, so a network vote changing the reserve is picked up automatically.
 */
export class XlmReserveComponentsDto {
  @ApiProperty({ description: 'Base reserve per entry in XLM, from the latest closed ledger', example: '0.5000000' })
  baseReserve!: string;

  @ApiProperty({ description: 'Trustlines, offers, signers, data entries and other subentries owned by the account', example: 3 })
  subentryCount!: number;

  @ApiProperty({ description: 'Entries this account pays the reserve for on behalf of other accounts', example: 0 })
  numSponsoring!: number;

  @ApiProperty({ description: 'Entries of this account whose reserve another account pays', example: 0 })
  numSponsored!: number;

  @ApiProperty({ description: '2 (the account itself) + subentryCount + numSponsoring - numSponsored', example: 5 })
  reserveEntries!: number;

  @ApiProperty({ description: 'reserveEntries * baseReserve, in XLM', example: '2.5000000' })
  minimumBalance!: string;

  @ApiProperty({ description: 'XLM locked by open sell offers (native selling liabilities)', example: '0.0000000' })
  sellingLiabilities!: string;
}

/**
 * One balance figure with its asset identity and the instant it was true
 * (#1525). Every amount in a wallet response carries its own `asOf` so a
 * client never has to guess which snapshot a number belongs to.
 */
export class WalletBalanceAmountDto {
  @ApiProperty({ description: 'Amount in the asset, 7-decimal string', example: '97.5000000' })
  amount!: string;

  @ApiProperty({ description: 'Asset code the amount is denominated in', example: 'XLM' })
  asset!: string;

  @ApiProperty({
    description: 'Asset issuer for non-native assets; null for native XLM',
    nullable: true,
    example: null,
  })
  assetIssuer!: string | null;

  @ApiProperty({ description: 'When this amount was true (ISO 8601)', example: '2026-12-18T10:00:03.120Z' })
  asOf!: string;
}

/**
 * Current, reserved and spendable XLM for one account (#1601, #1525).
 *
 * Reconciliation invariant: `settledBalance = reservedBalance + availableBalance`
 * (the legacy `currentBalance` / `spendableBalance` fields are aliases of
 * `settledBalance` / `availableBalance`). `reservedBalance` is capped at the
 * settled balance, so `availableBalance` is never negative; any amount the
 * account is short of its reserve requirement is reported separately in
 * `reserveShortfall` and never subtracted twice.
 */
export class XlmBalanceBreakdownDto {
  @ApiProperty({ description: 'Stellar account the breakdown is for', example: 'GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H' })
  accountId!: string;

  @ApiProperty({ description: 'Asset the amounts are in', enum: ['XLM'], example: 'XLM' })
  asset!: 'XLM';

  @ApiProperty({ description: 'Total native balance held by the account', example: '100.0000000' })
  currentBalance!: string;

  @ApiProperty({
    description:
      'Part of currentBalance that cannot be spent: the network minimum balance plus selling liabilities, capped at currentBalance. currentBalance = reservedBalance + spendableBalance.',
    example: '2.5000000',
  })
  reservedBalance!: string;

  @ApiProperty({ description: 'XLM that can be sent or used for fees right now', example: '97.5000000' })
  spendableBalance!: string;

  @ApiProperty({
    type: WalletBalanceAmountDto,
    description: 'Settled (on-ledger) balance with asset identity and as-of timestamp',
  })
  settled!: WalletBalanceAmountDto;

  @ApiProperty({
    type: WalletBalanceAmountDto,
    description: 'Reserved balance (network minimum + selling liabilities) with asset identity and as-of timestamp',
  })
  reserved!: WalletBalanceAmountDto;

  @ApiProperty({
    type: WalletBalanceAmountDto,
    description: 'Available balance (settled - reserved) with asset identity and as-of timestamp',
  })
  available!: WalletBalanceAmountDto;

  @ApiProperty({
    description:
      'How far currentBalance is below the reserve requirement (non-zero only after a base reserve increase or for under-funded accounts)',
    example: '0.0000000',
  })
  reserveShortfall!: string;

  @ApiProperty({ type: XlmReserveComponentsDto })
  reserve!: XlmReserveComponentsDto;

  @ApiProperty({ description: 'Sequence of the ledger the base reserve was read from', example: 51234567 })
  ledgerSequence!: number;

  @ApiProperty({ description: 'When the base-reserve ledger closed (ISO 8601)', example: '2026-12-18T10:00:00Z' })
  ledgerClosedAt!: string;

  @ApiProperty({ description: 'When this breakdown was calculated (ISO 8601)', example: '2026-12-18T10:00:03.120Z' })
  calculatedAt!: string;
}
