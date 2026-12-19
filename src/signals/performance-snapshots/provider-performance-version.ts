/**
 * Version of the provider performance aggregation logic. Stored alongside
 * every snapshot so historical rows remain interpretable after the metrics
 * or their input window semantics change.
 *
 * Increment this whenever `aggregateSignals` or its return semantics change
 * in a way that makes previously generated snapshots non-comparable.
 */
export const PROVIDER_PERFORMANCE_METRIC_VERSION = 'v1';
