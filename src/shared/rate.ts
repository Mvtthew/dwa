/**
 * How fast the workspace is spending: dollars a minute over the last minute, from samples of the
 * total. Pure; the daemon keeps the samples in memory, so a count begins again with the daemon.
 */

/** The total spent, as it was at a moment. */
export interface RateSample {
  at: number;
  total: number;
}

/** How far back the rate looks. */
export const RATE_WINDOW_MS = 60_000;
/** Samples closer together than this are one: the newer total replaces the older. */
export const RATE_STEP_MS = 1000;
/**
 * The shortest stretch a rate is worked out over. A first amount seen seconds after the count
 * began would otherwise read as a very high rate.
 */
const RATE_MIN_SPAN_MS = 20_000;

/**
 * The samples with one more. A total lower than the last one is a count that began again (a new
 * main session): what was sampled before says nothing of it. One sample from before the window
 * is kept, as what the spending in the window is measured from.
 */
export function addSample(samples: readonly RateSample[], at: number, total: number): RateSample[] {
  const last = samples.at(-1);
  if (last && total < last.total) return [{ at, total }];
  const next =
    last && at - last.at < RATE_STEP_MS
      ? [...samples.slice(0, -1), { at: last.at, total }]
      : [...samples, { at, total }];
  const from = at - RATE_WINDOW_MS;
  // The newest of those at or before the window's start stays; the older ones go.
  let first = 0;
  while (first + 1 < next.length && (next[first + 1]?.at ?? at) <= from) first++;
  return next.slice(first);
}

/** Dollars a minute over the window that ends at `now`; 0 with fewer than two samples. */
export function perMinute(samples: readonly RateSample[], now: number): number {
  const first = samples[0];
  const last = samples.at(-1);
  if (!first || !last || samples.length < 2) return 0;
  const from = now - RATE_WINDOW_MS;
  // What was spent before the window began does not count: the sample from before it is the
  // total the window started with.
  const base = first.total;
  const start = Math.max(first.at, from);
  if (last.at < from) return 0;
  const span = Math.max(now - start, RATE_MIN_SPAN_MS);
  return Math.max(0, ((last.total - base) / span) * 60_000);
}
