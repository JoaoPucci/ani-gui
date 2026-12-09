/**
 * The link picker's state: the offer it is for, the candidates, the
 * typed searches and the show picked — split from
 * $lib/history/link-session.svelte.ts, which extends it, for the
 * per-file complexity bar. Each load or search is numbered, and only
 * the latest one's answer is shown.
 *
 * The offer's reads and the picker's searches are reads of the page the
 * picker is on ($lib/navigation/visit): each takes the signal of the
 * arrival that began them, which the next arrival or the page going
 * cancels, and nothing a cancelled one answers is shown.
 */

import { parseHistoryEpisode } from '$lib/play/episode-number';
import { StepsBook } from '$lib/availability/steps-book.svelte';
import { visitSeries, type Visit } from '$lib/navigation/visit';
import type { LinkCandidate, LinkWarning } from '$lib/api';
import { loadCandidates, searchCandidates, type LinkDeps, type LinkOffer } from './link-offer';

export class LinkPicker {
	offer = $state<LinkOffer | null>(null);
	candidates = $state<LinkCandidate[] | null>(null);
	failed = $state(false);
	chosen = $state<LinkCandidate | null>(null);
	error = $state<string | null>(null);
	/** The episode the surface the picker opened from offers for the
	 *  card — what its card, breadcrumb or player shows — or null when
	 *  it named none. */
	protected shownEpisode = $state<number | null>(null);

	#pickerDeps: LinkDeps;
	// Where the offer's card goes on Continue, as the backend answers it.
	#steps: StepsBook;
	#query = 0;
	#reads = visitSeries();
	#visit: Visit | null = null;

	constructor(deps: LinkDeps) {
		this.#pickerDeps = deps;
		this.#steps = new StepsBook(deps.steps);
	}

	/** Ask where a Continue click on the card of `offer` goes — with
	 *  the guessed show's count, as the card's own click does before its
	 *  cap is measured — settling once that is answered. */
	protected askSteps(offer: LinkOffer | null): Promise<void> {
		if (offer) {
			this.#steps.update({
				offer: {
					cap: offer.current.episode_count,
					last_watched: parseHistoryEpisode(offer.entry.ep_no)
				}
			});
		}
		return this.#steps.settled();
	}

	/** What the chosen show would be worth a second look for, as the
	 *  backend answered with the candidates. */
	get warnings(): LinkWarning[] {
		return this.offer && this.chosen ? this.chosen.warnings : [];
	}

	/** The episode the card offers, as the card, the breadcrumb and the
	 *  player show it: the one the surface named, else the one a
	 *  Continue click plays for the row's guessed show, as the backend
	 *  answered it. None while that is not answered. */
	get episode(): string {
		if (!this.offer) return '';
		const episode = this.#episodeNow();
		return episode === undefined ? '' : String(episode);
	}

	#episodeNow(): number | undefined {
		return this.shownEpisode ?? this.#steps.now('offer')?.resume.episode;
	}

	/** {@link episode} as a number: at once when it is answered — the
	 *  reads after it start in the same turn, as they always did — else
	 *  once it is; `null` when the backend could not be asked. */
	#episodeNumber(): number | null | Promise<number | null> {
		return (
			this.#episodeNow() ?? this.#steps.when('offer').then((steps) => steps?.resume.episode ?? null)
		);
	}

	/** Begin the reads of an arrival, cancelling those of the one before. */
	protected beginReads(): Visit {
		this.#visit = this.#reads.next();
		return this.#visit;
	}

	/** `read(opts)`, with the signal of the arrival's reads, settled
	 *  only while that arrival's reads last. */
	protected kept<T>(read: (opts: { signal?: AbortSignal }) => Promise<T>): Promise<T> {
		const visit = this.#visit;
		return visit ? visit.keep(read({ signal: visit.signal })) : read({});
	}

	/** Show the offer's own candidates. */
	protected async loadFor(offer: LinkOffer): Promise<void> {
		this.chosen = null;
		this.error = null;
		this.failed = false;
		this.candidates = null;
		const query = ++this.#query;
		const known = this.#episodeNumber();
		const episode = known instanceof Promise ? await known : known;
		if (query !== this.#query || this.offer !== offer) return;
		// Without the episode the card offers, the candidates cannot be
		// measured against it: the backend is not answering, and the
		// picker says so, as it does when the candidates fail.
		if (episode === null) {
			this.candidates = [];
			this.failed = true;
			return;
		}
		const found = await this.kept((opts) => loadCandidates(this.#pickerDeps, offer, episode, opts));
		if (query !== this.#query || this.offer !== offer) return;
		this.candidates = found.candidates;
		this.failed = found.failed;
	}

	/** The candidates a typed search answers with. */
	async search(query: string): Promise<void> {
		const offer = this.offer;
		if (!offer) return;
		this.candidates = null;
		this.failed = false;
		const asked = ++this.#query;
		const current = () => asked === this.#query && this.offer === offer;
		try {
			const known = this.#episodeNumber();
			const episode = known instanceof Promise ? await known : known;
			if (episode === null) throw new Error('the episode the card offers is not answered');
			const found = await this.kept((opts) =>
				searchCandidates(this.#pickerDeps, offer, query, episode, opts)
			);
			if (current()) this.candidates = found;
		} catch {
			if (current()) {
				this.candidates = [];
				this.failed = true;
			}
		}
	}

	/** The page went: the reads of the arrival still out are cancelled. */
	endReads(): void {
		this.#reads.end();
	}

	/** Pick a show, or go back to the list (null). */
	choose(candidate: LinkCandidate | null): void {
		this.chosen = candidate;
		this.error = null;
	}
}
