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

import { visitSeries, type Visit } from '$lib/navigation/visit';
import type { LinkCandidate, LinkWarning } from '$lib/api';
import { loadCandidates, searchCandidates, type LinkDeps, type LinkOffer } from './link-offer';
import { OfferEpisode } from './link-episode';
import type { PickerUnit } from './link-unit';

export class LinkPicker {
	offer = $state<LinkOffer | null>(null);
	candidates = $state<LinkCandidate[] | null>(null);
	failed = $state(false);
	chosen = $state<LinkCandidate | null>(null);
	error = $state<string | null>(null);
	/** The episode the surface the picker opened from names for the
	 *  card's line — Home's card's Continue's; on the show page the one
	 *  Play opens from the row the page resumes; on the player the
	 *  episode the moment was in as the picker opened (the later one of a
	 *  file that holds two, past where it begins), kept while it is open
	 *  — or null when it handed none: the show page resuming no row,
	 *  where the picker asks where the card's line goes as Play would,
	 *  or a surface that could not say ({@link surfaceFailed}). */
	protected shownEpisode = $state<number | null>(null);
	/** The surface could not say which episode (the show page, whose
	 *  Play's question failed): the picker names none and asks nothing,
	 *  so its list says it could not load and a typed search fails too,
	 *  until it is opened again. */
	protected surfaceFailed = $state(false);
	/** The episode the offer's card plays on, as the backend answers
	 *  it: asked before the offer shows, and again as the picker opens
	 *  naming none, so it is drawn with one unless the backend could not
	 *  answer. */
	protected readonly episodes: OfferEpisode;

	#pickerDeps: LinkDeps;
	#query = 0;
	#reads = visitSeries();
	#visit: Visit | null = null;

	constructor(deps: LinkDeps) {
		this.#pickerDeps = deps;
		this.episodes = new OfferEpisode(deps.steps, deps.stepsAs, deps.leftPartWay);
	}

	/** What the chosen show would be worth a second look for, as the
	 *  backend answered with the candidates. */
	get warnings(): LinkWarning[] {
		return this.offer && this.chosen ? this.chosen.warnings : [];
	}

	/** The episode the picker names: the one the surface named (on the
	 *  player the one the moment was in as the picker opened), else the
	 *  one a Continue click on the card plays for the row's guessed
	 *  show, asked as the surface asks it ({@link LinkDeps.stepsAs}) and
	 *  as the backend answered it, the last answer while it is asked
	 *  again. None while no answer is in. */
	get episode(): string {
		return this.offer && !this.surfaceFailed ? this.episodes.label(this.shownEpisode) : '';
	}

	/** The video the card's episode starts, as the surface reads it
	 *  ($lib/history/link-unit): its range and last episode when it holds
	 *  several, none otherwise or while the episode is not known. */
	get unit(): PickerUnit {
		return this.episodes.unit(
			this.surfaceFailed ? null : this.offer,
			this.shownEpisode,
			this.#pickerDeps.unitLast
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
		const known = this.surfaceFailed ? null : this.episodes.number(this.shownEpisode);
		const episode = known instanceof Promise ? await known : known;
		if (query !== this.#query || this.offer !== offer) return;
		// Without the episode the picker names, the candidates cannot be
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
			const known = this.surfaceFailed ? null : this.episodes.number(this.shownEpisode);
			const episode = known instanceof Promise ? await known : known;
			if (episode === null) throw new Error('the episode the picker names is not answered');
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
		this.episodes.end();
	}

	/** Pick a show, or go back to the list (null). */
	choose(candidate: LinkCandidate | null): void {
		this.chosen = candidate;
		this.error = null;
	}
}
