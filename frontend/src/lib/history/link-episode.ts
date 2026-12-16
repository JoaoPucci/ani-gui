/**
 * The episode a link offer's card plays on, as the backend answers it
 * ($lib/availability/steps-book): the one the surface the picker opened
 * from named, else the one a Continue click plays for the row's guessed
 * show — the row's own episode again when it was left part-way, as the
 * card's Continue reopens it. Split from $lib/history/link-picker.svelte.ts
 * for the per-file complexity bar.
 */

import { parseHistoryEpisode } from '$lib/play/episode-number';
import { StepsBook } from '$lib/availability/steps-book.svelte';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import type { LinkOffer, SurfaceAsk } from './link-offer';
import { pickerUnit, type PickerUnit } from './link-unit';

/** What the surface the picker opened from handed it for the card's
 *  line: the episode it named; `null` when it named none, so the
 *  picker names the one the backend answers; or {@link UNANSWERED} when
 *  it could not say (the show page, whose Play's question failed), so
 *  the picker names none and asks nothing. */
export type Shown = number | null | typeof UNANSWERED;

/** The surface could not say which episode ({@link Shown}). */
export const UNANSWERED = 'unanswered';

/** {@link Shown} from what a surface passes as the picker opens: an
 *  episode, `null` when it could not say, nothing when it names none. */
export function shownFrom(episode: number | null | undefined): Shown {
	return episode === null ? UNANSWERED : (episode ?? null);
}

export class OfferEpisode {
	// Where the offer's card goes on Continue, as the backend answers it.
	#steps: StepsBook;
	// Whether an episode of a show was left part-way, as the card asks.
	#leftPartWay: ((kitsuId: string, episode: number) => boolean) | undefined;
	// What the surface asks the show's steps with.
	#stepsAs: ((kitsuId: string) => SurfaceAsk) | undefined;

	constructor(
		ask: (asks: StepsAsk[]) => Promise<Steps[]>,
		stepsAs?: (kitsuId: string) => SurfaceAsk,
		leftPartWay?: (kitsuId: string, episode: number) => boolean
	) {
		this.#steps = new StepsBook(ask);
		this.#stepsAs = stepsAs;
		this.#leftPartWay = leftPartWay;
	}

	/** Ask where a Continue click on the card of `offer` goes — with
	 *  the guessed show's count, as the card's own click does before its
	 *  cap is measured, unless the surface asks with its own (the show
	 *  page, Play's), naming the show and the audio and copy the
	 *  surface asks it in, so the files the sources keep are read as the
	 *  click reads them, and whether the row's episode of that show was
	 *  left part-way, as the card asks it — settling once that is
	 *  answered. */
	ask(offer: LinkOffer | null): Promise<void> {
		if (offer) {
			const show = offer.current.id;
			const last = parseHistoryEpisode(offer.entry.ep_no);
			this.#steps.update({
				offer: {
					cap: offer.current.episode_count,
					last_watched: last,
					left_part_way: last !== null && (this.#leftPartWay?.(show, last) ?? false),
					kitsu_id: show,
					...this.#stepsAs?.(show)
				}
			});
		}
		return this.#steps.settled();
	}

	/** The episode the picker names: `shown`, the one the surface named,
	 *  else the one the backend answered; none while that is not
	 *  answered, or when the surface could not say. */
	now(shown: Shown): number | undefined {
		if (shown === UNANSWERED) return undefined;
		return shown ?? this.#steps.now('offer')?.resume.episode;
	}

	/** {@link ask} again for `offer`, as the picker opens: nothing to
	 *  wait for when the answer to the ask as it is now is in hand,
	 *  else the ask settling. Settled and failed again, {@link now}
	 *  names none: the picker opens naming none and asks once more as
	 *  it reads its candidates, which say they failed if that fails
	 *  too, as on an arrival whose ask failed. */
	reasked(offer: LinkOffer): Promise<void> | undefined {
		const asked = this.ask(offer);
		return this.now(null) === undefined ? asked : undefined;
	}

	/** {@link now} as the picker's words draw it: while the answer to
	 *  the question asked now lapsed and is asked again, the last one
	 *  ($lib/availability/steps-book `lapsed`); none once that fails, as
	 *  when the backend cannot be asked, nor for an answer to a question
	 *  no longer asked. What an action reads stays {@link now}. */
	#drawn(shown: Shown): number | undefined {
		if (shown !== null) return this.now(shown);
		return (this.#steps.now('offer') ?? this.#steps.lapsed('offer'))?.resume.episode;
	}

	/** The video {@link now} starts for `offer`, as the picker's words
	 *  draw it ({@link #drawn}), its last episode as the surface reads it
	 *  (`lastOf`, $lib/history/link-unit): its range and last episode
	 *  when it holds several, none otherwise, with no offer or while no
	 *  episode is drawn. */
	unit(
		offer: LinkOffer | null,
		shown: Shown,
		lastOf?: (kitsuId: string, episode: number) => number | null
	): PickerUnit {
		const episode = offer ? this.#drawn(shown) : undefined;
		const last =
			offer && episode !== undefined && lastOf ? lastOf(offer.current.id, episode) : null;
		return pickerUnit(episode, last);
	}

	/** {@link now} as the picker names it ({@link #drawn}): empty while
	 *  no answer is in, or when the surface could not say. */
	label(shown: Shown): string {
		const episode = this.#drawn(shown);
		return episode === undefined ? '' : String(episode);
	}

	/** The page has gone: nothing more is asked. */
	end(): void {
		this.#steps.end();
	}

	/** {@link now}: at once when it is answered — the reads after it
	 *  start in the same turn, as they always did — else once it is;
	 *  `null` when the backend could not be asked, or at once when the
	 *  surface could not say. */
	number(shown: Shown): number | null | Promise<number | null> {
		if (shown === UNANSWERED) return null;
		return (
			this.now(shown) ?? this.#steps.when('offer').then((steps) => steps?.resume.episode ?? null)
		);
	}
}
