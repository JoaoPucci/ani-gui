/**
 * The page-load availability lookup, as a sequence rather than as
 * forty lines inside a component.
 *
 * Both routes run the same one: ask the provider about this show in this
 * mode, hand whatever comes back to the writeback so it can decide
 * which parts are still this lookup's to write, and report the
 * question answered — once, whichever way it went. A lookup that has
 * been cancelled reports nothing at all, because the page it was for
 * is not the page that would hear it.
 *
 * The component keeps the two reactive reads (`detail`, the mode) and
 * hands them here. Everything with an ordering rule in it lives on
 * this side, where it can be driven directly.
 */

import { shownExtras } from '$lib/availability/extras';
import { probeScope } from '$lib/availability/probe-scope';
import type { AvailabilityArgs, AvailabilityResponse } from '$lib/api';
import type { AvailabilityAnswer, AvailabilityPatch } from './availability-writeback';
import { availabilityVerdict, refusedByName } from '$lib/availability/verdict';

/** The show being asked about, in the shape the request wants. */
export interface AvailabilitySubject {
	title: string;
	altTitles: string[];
	episodeCount?: number;
	year?: number;
	kitsuId: string;
	status?: string;
	subtype?: string;
}

export interface AvailabilityLookupDeps {
	check: (args: AvailabilityArgs, opts?: { signal?: AbortSignal }) => Promise<AvailabilityResponse>;
	/** Opens the writeback ticket. Called before the request goes out,
	 *  so what it captures describes the moment the question was asked. */
	begin: () => (answer: AvailabilityAnswer) => AvailabilityPatch;
	apply: (patch: AvailabilityPatch) => void;
	/** False while the question is open, true once it is answered —
	 *  including when it failed, since "we asked and could not tell" is
	 *  an answer the page acts on. */
	setResolved: (resolved: boolean) => void;
	/** The verdict on whether the provider carries the show, as a gate
	 *  that must not act on a stale one — the warm — reads it: reset to
	 *  null when the question opens, and left there when the lookup
	 *  fails, so it is never a verdict retained from an earlier lookup
	 *  (a mode flip whose new lookup failed reports null, not the other
	 *  mode's answer). When the lookup answers, the verdict goes through
	 *  the same ownership decision as the patch: a cache-bypassing
	 *  re-ask that answered meanwhile owns it, the patch omits it, and
	 *  nothing is published here — the page's own handling of the
	 *  re-ask's patch is what sets it then. */
	setListed: (listed: boolean | null) => void;
	/** Call `fn` after `ms`; returns the canceller. Omitted, a timer. */
	later?: (fn: () => void, ms: number) => () => void;
}

/** How long the lookup waits before each time it asks again for extras
 *  still being read: the read is one hianime search and listing, made
 *  after the answer. Past the last, the next lookup asks. */
export const EXTRAS_WAITS = [3000, 8000, 20000] as const;

const timer = (fn: () => void, ms: number) => {
	const id = setTimeout(() => fn(), ms);
	return () => clearTimeout(id);
};

/**
 * Start one lookup. Returns the canceller: after it runs, nothing
 * further is written and the resolved flag is left where the next
 * lookup will set it.
 */
export function startAvailabilityLookup(
	subject: AvailabilitySubject,
	mode: 'sub' | 'dub',
	deps: AvailabilityLookupDeps
): () => void {
	let cancelled = false;
	// The lookup's own run: a lookup cancelled — asked again for another
	// mode or show on the same page — stops its probe too.
	const run = probeScope.begin();
	deps.setResolved(false);
	deps.setListed(null);
	const settle = deps.begin();
	const args: AvailabilityArgs = {
		title: subject.title,
		mode,
		alt_titles: subject.altTitles,
		episode_count: subject.episodeCount,
		year: subject.year,
		kitsu_id: subject.kitsuId,
		status: subject.status,
		subtype: subject.subtype
	};
	let stopWaiting = () => {};
	// An answer whose extras are still being read from hianime (the
	// direct route answered, `extras_unread`): the read lands in the
	// row after the answer, so the page asks again, a few times, and
	// draws the extras and the versions the read named once it has.
	const askAgain = (attempt: number) => {
		const wait = EXTRAS_WAITS[attempt];
		if (cancelled || wait === undefined) return;
		stopWaiting = (deps.later ?? timer)(() => {
			if (cancelled) return;
			deps
				.check(args, { signal: run.signal })
				.then((again) => {
					if (cancelled || availabilityVerdict(again) !== true) return;
					if (again.extras_unread === true) {
						askAgain(attempt + 1);
						return;
					}
					// Settled against the lookup's own ticket: what a
					// re-ask established since is the re-ask's, and only the
					// extras and versions are this one's to add.
					const owned = settle({
						available: true,
						count: again.episode_count,
						extraEpisodes: shownExtras(again),
						versions: again.versions ?? []
					});
					if (owned.extraEpisodes === undefined) return;
					deps.apply({ extraEpisodes: owned.extraEpisodes, versions: owned.versions });
				})
				.catch(() => {
					// Unanswered: the page keeps what the first answer drew.
				});
		}, wait);
	};
	void deps
		.check(args, { signal: run.signal })
		.then((r) => {
			if (cancelled) return;
			// An unsettled answer reached the provider and established
			// nothing: its `available: false` is not a verdict, so the
			// page keeps what it had for this audio
			// ($lib/availability/row), as it does when the lookup fails
			// — unless it is a refusal by name, which is the verdict
			// that the catalogue does not carry the show.
			const available = availabilityVerdict(r);
			if (available === null) return;
			// Whatever a re-ask has since established is the re-ask's —
			// it is newer and it bypassed the cache. Anything it left
			// unanswered is still this lookup's to fill.
			// The show's versions travel in the patch, owned with the
			// count: a refused pool has no pick, so a refusal names none.
			const patch = settle({
				available,
				count: r.episode_count,
				extraEpisodes: shownExtras(r),
				versions: r.versions ?? [],
				...(refusedByName(r) ? { refused: true } : {})
			});
			if (patch.available !== undefined) deps.setListed(patch.available);
			deps.apply(patch);
			if (r.extras_unread === true) askAgain(0);
		})
		.catch(() => {
			// Nothing established. The page keeps what it had for this
			// audio, and the lazy failure path in the click handler still
			// surfaces it.
		})
		.finally(() => {
			if (!cancelled) deps.setResolved(true);
		});
	return () => {
		cancelled = true;
		stopWaiting();
		run.end();
	};
}
