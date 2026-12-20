/**
 * The show page's link session: the quiet offer the page a Continue
 * card's player opened makes — for a guess, or a line the user named a
 * show for — the picker it opens, and the link.
 *
 * The page hands it what the app provides ($lib/history/link-offer.ts)
 * and three effects of its own — a notice, a navigation, a refresh of
 * what it reads from the history (empty on the show page, which hears
 * of every link from the app instead, $lib/history/link-deps.ts)
 * — and renders its state. Arriving on
 * a page decides the offer; a later arrival outdates an earlier one
 * still out. A link opens the chosen show's page without the card's
 * row, refreshing it first when it is the page the link was made on,
 * unless the user left the page while the link was out. Its notice is
 * a plain confirmation: the answer is the viewer's, and the way to
 * change it is Home's "Not what you watched?", the player's "Not this
 * show…" or the show page's "Not this show?", which stay on every
 * line the user named a show for ($lib/history/picked-offer.ts).
 */

import type { LinkOutcome, ReadOptions } from '$lib/api';
import { settleOnThrow } from '$lib/settle-on-throw';
import { linkAnswered, linkFailed } from './link-answer';
import { LinkPicker } from './link-picker.svelte';
import { Openings } from './link-openings';
import { shownFrom } from './link-episode';
import { guessedGroup, type LinkDeps } from './link-offer';
import { surfaceOfferRead, type OfferSurface, type SurfaceFind } from './picked-offer';

/** A notice to the user. */
export interface LinkNotice {
	kind: 'success' | 'error';
	message: string;
}

export interface LinkSessionDeps extends LinkDeps {
	notify: (notice: LinkNotice) => void;
	/** Go to the show page of `kitsuId`, as opened from the guessed
	 *  card's row `row` when one is given. */
	showPage: (kitsuId: string, row: string | null) => void;
	/** Read again what the page reads from the history. */
	refresh: () => void;
	/** Read the card's line again after a link a later correction
	 *  overtook, on a surface that reads nothing again on `refresh` (the
	 *  player): its question is about a line that now records another
	 *  answer. Omitted, `refresh` reads it. */
	reread?: () => void;
	/** The path the app is on now. */
	here: () => string;
	/** The Sub or Dub the viewer watches the show `shownId` in, as the
	 *  surface plays it — its own choice, else the Settings default —
	 *  or null when none is known yet. */
	audioInForce?: (shownId: string) => 'sub' | 'dub' | null;
}

export class LinkSession extends LinkPicker {
	open = $state(false);
	busy = $state(false);
	/** Whether the latest arrival's offer is decided. */
	settled = $state(false);
	/** Whether the latest arrival's offer could not be read: none is
	 *  known either way, and the next arrival asks again. */
	unread = $state(false);
	/** The history rows the card stands for, once worked out. */
	group = $state<string[] | null>(null);

	#deps: LinkSessionDeps;
	#arrival = 0;
	#groupAsk = 0;
	// The openings of the picker, counting arrivals too: one that waited
	// opens nothing once another opening or an arrival was made, or its
	// offer was taken away ($lib/history/link-openings).
	#openings = new Openings();
	#pageId = '';

	/** How many arrivals the page has had: a link answered after a
	 *  later one leaves that one's state alone. */
	protected get arrivals(): number {
		return this.#arrival;
	}

	constructor(deps: LinkSessionDeps) {
		super(deps);
		this.#deps = deps;
	}

	/** Outdate every arrival still out, and every link answered after
	 *  this, as a later arrival does. */
	protected supersede(): void {
		++this.#arrival;
		this.#openings.next();
	}

	/** The page `pageId` was opened, from the guessed card's row `row`
	 *  or from anywhere else (null). Whether its offer stands as the
	 *  session's: no when a later arrival overtook it. */
	async arrive(row: string | null, pageId: string): Promise<boolean> {
		const arrival = ++this.#arrival;
		this.#openings.next();
		const reads = this.beginReads();
		this.#pageId = pageId;
		this.offer = null;
		this.open = false;
		this.settled = false;
		this.group = null;
		this.unread = false;
		const found = await this.findOffer(row, pageId, { signal: reads.signal });
		if (arrival !== this.#arrival) return false;
		// The episode the offer's card plays on, answered before the offer
		// shows, so it is drawn with one unless the backend could not
		// answer.
		await this.episodes.ask(found.offer);
		if (arrival !== this.#arrival) return false;
		this.offer = found.offer;
		this.unread = found.unread;
		this.settled = true;
		return true;
	}

	/** The offer the page `pageId` makes for the card row `row`: a
	 *  guess's, else the way to change again a row the user named a show
	 *  for ($lib/history/picked-offer.ts). */
	protected async findOffer(
		row: string | null,
		pageId: string,
		opts: ReadOptions
	): Promise<SurfaceFind> {
		return surfaceOfferRead(this.#deps, row, pageId, this.surface, opts);
	}

	/** What the surface is, for its offer ($lib/history/picked-offer.ts):
	 *  the show page may ask about a guess, is not the player, and carries
	 *  the verdict of the guessed card its row came from. It arrives with
	 *  a card's row only from the player of that card's line (`?guessed=`):
	 *  a guessed session's, or one that can change the line's show again.
	 *  The verdict stands only while the line's guessed play does in this
	 *  run ($lib/history/guess-plays.ts), and a line the user named is only
	 *  offered again. */
	protected get surface(): OfferSurface {
		return { asksGuess: true, inPlayer: false, carried: true };
	}

	/** Open the picker on the offer's candidates, naming `episode` —
	 *  the one the surface it opened from names for the card's line
	 *  ($lib/history/link-picker.svelte.ts) — when given; `null` when the
	 *  surface could not name it, and the picker names none. */
	async start(episode?: number | null): Promise<void> {
		const offer = this.offer;
		if (!offer) return;
		// Handed no episode (`undefined`), where the row's Continue goes is
		// asked again in the audio and copy the surface plays as the
		// picker opens (OfferEpisode.reasked): with its answer in hand the
		// picker opens in this turn, as it always did, else once the ask
		// settles, and only if no later opening or arrival came meanwhile
		// and the offer is still the session's (a link landing takes it
		// away).
		const opening = this.#openings.next();
		if (episode === undefined) {
			const settling = this.episodes.reasked(offer);
			if (settling) await settling;
			if (!this.#openings.stands(opening, offer, this.offer)) return;
		}
		this.shownEpisode = shownFrom(episode);
		this.open = true;
		this.group = null;
		// The latest opening's answer stands; a history that cannot be
		// read leaves the card's row alone, as a row whose match cannot
		// be read is left out of the group.
		const ask = ++this.#groupAsk;
		// Read ahead under the arrival's reads: the page going cancels it,
		// and a cancelled read sets no group.
		void this.kept((opts) => guessedGroup(this.#deps, offer, opts))
			.catch(() => [offer.entry.id])
			.then((group) => {
				if (ask === this.#groupAsk && this.offer === offer) this.group = group;
			});
		await this.loadFor(offer);
	}

	/** Close the picker, unless a link is in flight. */
	cancel(): void {
		if (!this.busy) this.open = false;
	}

	/** Save the pick, as `confirm` does; whether it was saved for the
	 *  arrival still on the surface, so what follows a pick there — the
	 *  player's switch — follows only one made on it. A save that lands
	 *  after the surface moved to another arrival, or was left, answers
	 *  no. */
	async confirmHere(): Promise<boolean> {
		const arrival = this.arrivals;
		return (await this.confirm()) && arrival === this.arrivals;
	}

	/** Link the card's guessed rows to the chosen show; whether it did.
	 *  True means saved, not saved for the visit now on screen: a link
	 *  that lands after a later arrival leaves that visit as it is. */
	async confirm(): Promise<boolean> {
		const offer = this.offer;
		const chosen = this.chosen;
		if (!offer || !chosen || this.busy) return false;
		const from = this.#pageId;
		// Where the user is as the link starts. One who leaves while it is
		// out is not brought back; a surface that moved on to another card
		// meanwhile keeps that card's state, and only reads its history
		// again.
		const at = this.#deps.here();
		const arrival = this.#arrival;
		const onSurface = () => this.#deps.here() === at;
		const stayed = () => arrival === this.#arrival && onSurface();
		this.busy = true;
		this.error = null;
		const asked = {
			session: this,
			deps: this.#deps,
			offer,
			chosen: chosen.ref,
			from,
			stayed,
			onSurface
		};
		let outcome: LinkOutcome;
		try {
			const rows = this.group ?? (await guessedGroup(this.#deps, offer));
			outcome = await this.#deps.link(offer.entry.id, rows, chosen.ref.id);
		} catch (e) {
			this.busy = false;
			// The page holds no promise of the link: a failure path that
			// throws is logged, and the link still answers failed.
			await settleOnThrow('link: a failed link could not be said', () => linkFailed(e, asked));
			return false;
		}
		this.busy = false;
		// $lib/history/link-answer.ts: an overtaken link saved nothing. A
		// step after the save that throws is logged, and the link still
		// answers as it saved: it is not a failed link.
		let saved = outcome.overtaken !== true;
		await settleOnThrow('link: a saved link could not be answered', () => {
			saved = linkAnswered(outcome, asked);
		});
		return saved;
	}
}
