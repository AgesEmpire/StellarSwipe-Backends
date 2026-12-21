/**
 * Bounded metric label helpers (Issue #1430).
 *
 * Prometheus label values must come from a small, fixed set of categories.
 * Any value derived from user input (user IDs, arbitrary asset symbols,
 * free-form error messages, raw URLs, …) would otherwise create unbounded
 * time-series cardinality and can leak PII into the metrics store.
 *
 * `normalizeLabel` maps an arbitrary value onto an approved allowlist and
 * falls back to a fixed `other` bucket. Every rejection/normalization is
 * counted on `metric_label_normalizations_total` so operators can see that
 * an allowlist is being hit without ever recording the raw value.
 */

export const OTHER_LABEL_VALUE = 'other';

export interface LabelNormalizationResult {
  /** Value safe to use as a Prometheus label. */
  value: string;
  /** True when the input was not on the allowlist and was replaced. */
  normalized: boolean;
}

/**
 * Normalize a single label value against an allowlist.
 *
 * Matching is case-insensitive and trims surrounding whitespace; the returned
 * value is always the canonical allowlist entry (never the raw input), so
 * casing/whitespace variants cannot multiply cardinality either.
 */
export function normalizeLabel(
  raw: unknown,
  allowed: readonly string[],
  fallback: string = OTHER_LABEL_VALUE,
): LabelNormalizationResult {
  if (typeof raw === 'string') {
    const candidate = raw.trim().toLowerCase();
    if (candidate.length > 0) {
      const match = allowed.find((entry) => entry.toLowerCase() === candidate);
      if (match !== undefined) {
        return { value: match, normalized: false };
      }
    }
  }
  return { value: fallback, normalized: true };
}

/**
 * Normalize a numeric label (e.g. HTTP status code) into a bounded bucket.
 * Exact codes on the allowlist are kept; everything else collapses to a
 * class bucket (`4xx`, `5xx`, …) so a flood of arbitrary codes cannot
 * explode cardinality.
 */
export function normalizeStatusClass(
  statusCode: number,
  allowed: readonly number[] = [],
): LabelNormalizationResult {
  if (Number.isInteger(statusCode) && allowed.includes(statusCode)) {
    return { value: String(statusCode), normalized: false };
  }
  if (!Number.isFinite(statusCode) || statusCode < 100 || statusCode > 599) {
    return { value: OTHER_LABEL_VALUE, normalized: true };
  }
  const bucket = `${Math.floor(statusCode / 100)}xx`;
  return { value: bucket, normalized: true };
}

/**
 * Normalize a free-form identifier (route, entity, dependency name) into a
 * bounded shape: only the allowlisted literal is kept, otherwise the value is
 * collapsed to `other`. Never returns any part of the raw input.
 */
export function normalizeIdentifier(
  raw: unknown,
  allowed: readonly string[],
): LabelNormalizationResult {
  return normalizeLabel(raw, allowed);
}
