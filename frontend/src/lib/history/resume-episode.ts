/**
 * Click-time cap resolution for a Continue Watching card: the cap the
 * episode Continue plays is bounded by. Where Continue goes from the
 * row within that cap is the backend's answer
 * (`POST /api/availability/steps`, $lib/history/start-resume).
 *
 * Cards render the moment their Kitsu match lands, which means a
 * click can arrive before the background availability probe has
 * reported the true playable cap. Kitsu's announced episode_count
 * can overshoot what's actually playable — a lagging dub is the
 * common case (watched 12, Kitsu says 24, only 12 dubbed) — and
 * advancing past the real cap forwards a phantom episode into an
 * episode-not-released error where the probed cap would have
 * replayed the last one.
 *
 * So the click resolves the cap itself: an unknown cap costs one
 * interactive availability lookup — cache-first on the backend, and
 * the card's resume spinner is already up while it runs; a failed or
 * countless lookup falls back to Kitsu's count, which is exactly the
 * pre-probe behavior and no worse than the background probe failing.
 *
 * A cap the background probe delivered is used as-is only when the
 * backend reports it as EXACT. When the scraper gate refuses the
 * detail fetch, or that fetch fails, the count comes from the search
 * hit instead — it counts half episodes as whole ones, so it runs
 * high, and by an unbounded amount when a show carries several tags.
 *
 * Provenance rather than position decides. An earlier version
 * revalidated only when the next episode was exactly the cap, which
 * silently assumed the overcount was one; with two tags the phantom
 * sits below the cap where that check never looks. So any approximate
 * cap is revalidated interactively — the lane that is neither paced
 * nor breaker-refused, and which now misses the cache, since the
 * backend refuses to serve an approximate row.
 *
 * A failed revalidation keeps the approximate number rather than
 * regressing to no cap at all. That is the residual case: it is the
 * best figure available, and it is the behaviour that shipped.
 *
 * `readCap` exists because the caller's cap is a SNAPSHOT taken when
 * the click fired, and the background probe can land while the
 * interactive lookup is still in flight. If that lookup then fails,
 * falling back to Kitsu would discard an exact cap already in hand —
 * and Kitsu's count is the very number the probe exists to correct.
 * It reports provenance alongside the count, because "prefer the
 * published cap" is only safe while that cap is exact: against an
 * approximate snapshot, an equally approximate publication is not an
 * improvement, and only a confirmed one displaces it.
 * Optional: callers with no live view of the cap simply omit it.
 */

export async function resolveResumeCap(
	playableCount: number | null,
	kitsuCount: number | null,
	fetchCount: () => Promise<{ count: number | null; approximate: boolean }>,
	readCap?: () => { count: number | null; approximate: boolean } | null,
	playableCountApproximate = false
): Promise<{ cap: number | null; count: number | null; approximate: boolean }> {
	if (typeof playableCount === 'number' && !playableCountApproximate) {
		return measured({ count: playableCount, approximate: false });
	}
	const answer = best(await answered(fetchCount), published(readCap));
	if (answer) return measured(answer);
	// Neither side answered. A snapshot is kept, still unconfirmed: the
	// next click revalidates again rather than inheriting a false
	// confirmation.
	if (typeof playableCount === 'number')
		return measured({ count: playableCount, approximate: true });
	// Nobody measured a cap. Kitsu's count still bounds Continue — it is
	// the pre-probe behaviour — but it is not an answer, so it is not
	// reported as one; `approximate` describes a measured cap, and there
	// is none.
	return { cap: kitsuCount, count: null, approximate: false };
}

/** A measured cap: what Continue is bounded by, and what is reported. */
function measured(cap: { count: number; approximate: boolean }) {
	return { cap: cap.count, count: cap.count, approximate: cap.approximate };
}

/**
 * Which of two answers about the same cap to trust.
 *
 * An exact answer beats an approximate one whichever side it arrived
 * from — the same rule the cap authority applies to a late loader
 * callback, and for the same reason: a confirmed detail fetch is
 * better information than a search-hit count, and choosing by
 * position instead lets an approximate number overwrite a measured
 * one. Between two of equal confidence the interactive lookup wins,
 * because it is the one this click asked for.
 */
function best(lookup: Answer, published: Answer): Answer {
	if (!lookup) return published;
	if (!published) return lookup;
	return lookup.approximate && !published.approximate ? published : lookup;
}

/**
 * The live cap, read AFTER the lookup settles so a probe that landed
 * mid-flight is visible, and normalised: a reader with no count is
 * not an answer.
 */
function published(readCap?: () => { count: number | null; approximate: boolean } | null): Answer {
	const cap = readCap?.() ?? null;
	return cap?.count == null ? null : { count: cap.count, approximate: cap.approximate };
}

/** An answer that carries a number. `null` means nobody measured one. */
type Answer = { count: number; approximate: boolean } | null;

/**
 * A lookup result that actually carries a count. A throw and a
 * `{count: null}` answer are the same thing to every caller here: no
 * cap was established, so nothing about the existing one was
 * confirmed either.
 */
async function answered(
	fetchCount: () => Promise<{ count: number | null; approximate: boolean }>
): Promise<{ count: number; approximate: boolean } | null> {
	try {
		const r = await fetchCount();
		return r.count == null ? null : { count: r.count, approximate: r.approximate };
	} catch {
		return null;
	}
}
