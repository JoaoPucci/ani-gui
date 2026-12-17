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

import { probeScope } from '$lib/availability/probe-scope';
import type { AvailabilityArgs } from '$lib/api';
import type { PageAvailability } from '$lib/availability/offer';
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
	check: (
		args: AvailabilityArgs,
		opts?: {
			signal?: AbortSignal;
			onRefill?: (answer: PageAvailability) => void;
			onRefillEnd?: () => void;
			onSent?: () => void;
		}
	) => Promise<PageAvailability>;
	/** Told each time the question is sent, until the lookup is
	 *  cancelled. */
	onSent?: () => void;
	/** Opens the writeback ticket. Called before the request goes out,
	 *  so what it captures describes the moment the question was asked. */
	begin: () => (answer: AvailabilityAnswer) => AvailabilityPatch;
	apply: (patch: AvailabilityPatch) => void;
	/** False while the question is open, true once it is answered —
	 *  including when it failed, since "we asked and could not tell" is
	 *  an answer the page acts on. */
	setResolved: (resolved: boolean) => void;
	/** Says whether the show's answer is all in: false as the question
	 *  goes out, true once it is answered and any reading behind the
	 *  answer has been read once more or given up. */
	setSettled?: (settled: boolean) => void;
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
}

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
	deps.setSettled?.(false);
	// Settled once the question is answered and the read once more
	// behind the answer is over, which may come first.
	let answered = false;
	let readAgainOver = false;
	const sayIfSettled = () => {
		if (!cancelled && answered && readAgainOver) deps.setSettled?.(true);
	};
	deps.setListed(null);
	const settle = deps.begin();
	/** Write what `r` establishes, for the page this lookup is for. */
	const write = (r: PageAvailability) => {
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
			extraEpisodes: r.extra_episodes,
			versions: r.versions ?? [],
			...(refusedByName(r) ? { refused: true } : {}),
			// An offer says how far the episodes it holds back go; the
			// released answer says nothing of it, and writes nothing.
			...(r.heldUpto !== undefined ? { heldUpto: r.heldUpto } : {}),
			...(r.offered !== undefined ? { offered: r.offered } : {})
		});
		if (patch.available !== undefined) deps.setListed(patch.available);
		deps.apply(patch);
	};
	void deps
		.check(
			{
				title: subject.title,
				mode,
				alt_titles: subject.altTitles,
				episode_count: subject.episodeCount,
				year: subject.year,
				kitsu_id: subject.kitsuId,
				status: subject.status,
				subtype: subject.subtype
			},
			// An answer that went out ahead of a source still being read
			// is read once more when the reading lands, and written the
			// same way: the question was answered by the first.
			{
				signal: run.signal,
				onRefill: write,
				onRefillEnd: () => {
					readAgainOver = true;
					sayIfSettled();
				},
				...(deps.onSent
					? {
							onSent: () => {
								if (!cancelled) deps.onSent?.();
							}
						}
					: {})
			}
		)
		.then(
			(r) => {
				// Answered: a page that cannot take the answer keeps what it
				// had, and the read once more behind it goes on.
				try {
					write(r);
				} catch {
					/* nothing established */
				}
			},
			() => {
				// No answer, so nothing is read once more either.
				readAgainOver = true;
				// Nothing established. The page keeps what it had for this
				// audio, and the lazy failure path in the click handler still
				// surfaces it.
			}
		)
		.finally(() => {
			if (!cancelled) deps.setResolved(true);
			answered = true;
			sayIfSettled();
		});
	return () => {
		cancelled = true;
		run.end();
	};
}
