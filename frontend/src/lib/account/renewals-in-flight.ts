// The renewals and refusals of each provider's sign-in under way now,
// shared by the bearer's reader (`fresh-bearer.ts`) and the handling of
// a refused bearer (`refused-bearer.ts`), so neither starts an exchange
// of a refresh token the other is already exchanging.

import type { Provider } from './types';

/**
 * Per-provider in-flight refresh promise (`freshBearerFor`). When two call sites hit the
 * same near-expiry connected provider at once, both would otherwise
 * reach `freshBearer` with the same snapshot and start independent
 * refresh-token exchanges; with rotating refresh tokens that races two
 * rotations to disk while only one survives in memory. Sharing the promise
 * means concurrent callers get the same rotated account from a single exchange.
 * Cleared once it settles so a later call (e.g. after the token drifts back
 * toward expiry) starts a fresh one.
 *
 * The entry is tagged with the `accountGeneration` captured when it
 * started. A caller only reuses it while that generation still matches:
 * if the user disconnected / reconnected the provider mid-flight the
 * generation has advanced, the pending refresh belongs to the old
 * account (and will resolve `superseded`), and reusing it would fall
 * back to the previous session's bearer for the new connection — i.e.
 * the prior user's token. A generation-changed
 * caller starts its own refresh instead.
 */
export const renewals = new Map<
	Provider,
	{ generation: number; promise: Promise<string | null> }
>();

/**
 * Per-provider in-flight handling of a refused bearer. Several calls can
 * meet the same refused bearer before its renewal lands — a refused
 * write and the re-read it announces — and each renewal exchanges the
 * same refresh token: a tracker that rotates them refuses the second,
 * which would end the sign-in the first renewed. Refusals of one bearer
 * under one account generation share one handling, and a reader asking
 * for the bearer meanwhile waits for it (`freshBearerFor`).
 */
export const refusals = new Map<
	Provider,
	{ generation: number; bearer: string; promise: Promise<void> }
>();

/** The bearer a refusal's own renewal issued, per provider, under the
 *  account generation it was issued in and when. A refusal of that
 *  bearer within `REFUSAL_LOOP_WINDOW_MS` is not renewed again: a
 *  tracker that refuses what it has just issued would keep the page's
 *  re-read and the renewal going round, so the sign-in ends instead.
 *  Later, a refusal is the bearer lapsing and is renewed as usual. A
 *  bearer from anywhere else — a proactive renewal, a new sign-in — is
 *  never recorded here. */
export const renewedOnRefusal = new Map<
	Provider,
	{ generation: number; bearer: string; issuedAtMs: number }
>();

/** How long after a renewal on refusal a refusal of the bearer it issued
 *  counts as the tracker refusing what it has just issued. The page's
 *  re-read that brings the loop round waits up to 75 s between its six
 *  attempts (15 s for plain failures, a minute for a rate limit); with
 *  each attempt at the backend's 30 s request timeout, that comes to
 *  about 4¼ minutes. A bearer refused this soon is not lapsing: MAL's
 *  last an hour or more. */
export const REFUSAL_LOOP_WINDOW_MS = 5 * 60_000;

/** Test-only: forget every renewal, refusal and recorded bearer. */
export function resetRenewalsInFlight(): void {
	renewals.clear();
	refusals.clear();
	renewedOnRefusal.clear();
}
