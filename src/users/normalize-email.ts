/** Canonical form of an email for lookups and uniqueness checks. */
export function normalizeEmailForLookup(email: string): string {
  return email.normalize('NFC').trim().toLowerCase();
}
