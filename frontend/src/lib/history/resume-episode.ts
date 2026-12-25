/**
 * Click-time cap resolution for a Continue Watching card.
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
 * falling back to Kitsu would discard a cap already in hand — and
 * Kitsu's count is the very number the probe exists to correct.
 * It reports provenance alongside the count, because "prefer the
 * published cap" over the lookup's own answer is only safe while that
 * cap is exact: an approximate publication does not displace an
 * approximate lookup answer, and only a confirmed one does. With no
 * lookup answer, the publication replaces the snapshot even when it is
 * approximate too, being the newer reading.
 * Optional: callers with no live view of the cap simply omit it.
 *
 * What this settles is the source's count and its provenance. The
 * resume click ($lib/history/start-resume) turns it into the cap it
 * asks the backend where Continue goes with
 * (`POST /api/availability/steps`) through `resumeCap`, the rule the
 * card and the show page share — which falls back to the anime
 * database's count when this settles none, and stops at an airing
 * show's aired count.
 */

export async function resolveResumeCount(
	playableCount: number | null,
	fetchCount: () => Promise<{ count: number | null; approximate: boolean }>,
	readCap?: () => { count: number | null; approximate: boolean } | null,
	playableCountApproximate = false
): Promise<{ count: number | null; approximate: boolean }> {
	if (typeof playableCount === 'number' && !playableCountApproximate) {
		return { count: playableCount, approximate: false };
	}
	if (typeof playableCount === 'number') {
		const answer = best(await answered(fetchCount), published(readCap));
		if (answer) return answer;
		// Neither side answered. Keep the snapshot, still unconfirmed:
		// the next click revalidates again rather than inheriting a
		// false confirmation.
		return { count: playableCount, approximate: true };
	}
	const answer = best(await answered(fetchCount), published(readCap));
	if (answer) return answer;
	// Nobody measured a cap. The click goes by Kitsu's count — the
	// pre-probe behaviour — but it is not an answer, so it is not
	// reported as one. `approximate` describes a CAP, and there is none.
	return { count: null, approximate: false };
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
