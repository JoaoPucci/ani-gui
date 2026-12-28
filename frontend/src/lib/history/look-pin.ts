// What a Continue card's pinned look ($lib/history/look-book) draws, and
// when it no longer describes the card: the rules the book applies,
// split from it for the per-file complexity bar, and tested through it.

import type { KitsuAnimeRef } from '$lib/api';
import {
	decideLook,
	offeredEpisode,
	posterSource,
	type CardText,
	type LookInputs,
	type ProxyUrl,
	type SettledLook
} from './card-look';

/** What a card renders. */
export interface CardLookState {
	/** null while the card is a skeleton. */
	look: SettledLook | null;
	/** Live text, or the remembered text until the live details catch
	 *  up: its show alone while where the card goes is not drawn. */
	text: CardText | null;
	/** The look and text were known when the card first drew, so they
	 *  draw at once; an image the browser has yet to load still fades in. */
	instant: boolean;
	/** The look a still that landed later took the place of; null otherwise. */
	landedOver: SettledLook | null;
}

/** A card's look as it draws it, without its text. */
export type KeptLook = Omit<CardLookState, 'text'>;

/** The look a card is pinned to. */
export interface Pin {
	look: SettledLook;
	/** The text it was pinned with, a remembered card's from the last
	 *  visit: its show is what it names while where it goes is asked. */
	text: CardText | null;
	instant: boolean;
	landedOver: SettledLook | null;
	/** Drawn once where the card goes could not be asked: kept until its
	 *  answer's look is decided. */
	untold?: true;
}

/** A look decided for another show or another episode is no longer this card's. */
function contradicted(pin: { look: SettledLook }, inputs: LookInputs): boolean {
	const { match } = inputs;
	if (match === undefined) return false;
	if ((match?.id ?? null) !== pin.look.matchId) return true;
	return match !== null && inputs.offered !== pin.look.episode;
}

/** Whether `pin` no longer describes the card: contradicted, or, for a
 *  card drawn once it could not be asked, matched to another show. */
export function pinOverridden(pin: Pin, inputs: LookInputs): boolean {
	if (!pin.untold) return contradicted(pin, inputs);
	return inputs.match !== undefined && (inputs.match?.id ?? null) !== pin.look.matchId;
}

/** The line a card remembered from the last visit keeps until the live
 *  details catch up (`remembered`), but for the episodes it names: the
 *  answer's (`live`) when they differ, as a file that held two episodes
 *  last visit may hold one now. */
function rememberedLine(remembered: CardText | null, live: CardText | null): CardText | null {
	if (!remembered || !live || remembered.range === live.range) return remembered;
	return live;
}

/** `text`'s show alone, naming no episode. */
function showOnly(text: CardText | null): CardText | null {
	return text && { show: text.show, tag: null, title: null, episodeLabel: null, range: null };
}

/** Whether the live details for the offered episode are in. */
function detailsIn(inputs: LookInputs): boolean {
	return (
		inputs.match === null ||
		offeredEpisode(inputs.episode, inputs.offered, inputs.episodeFor) !== undefined
	);
}

/** Whether the live details name the offered episode: in, and not
 *  naming no row for want of a count, which tells nothing a remembered
 *  line could be wrong about. */
function named(inputs: LookInputs): boolean {
	return detailsIn(inputs) && inputs.noRowForWantOfCount !== true;
}

/** Whether the look a card's details settled on (`truth`) is what the
 *  next visit draws, over what an earlier visit left (`prior`): not
 *  when they name no row for want of a count and the earlier visit's
 *  look is of the same episode of the same show, whose line that visit
 *  named. */
export function remembers(
	prior: { look: SettledLook } | undefined,
	truth: SettledLook,
	inputs: LookInputs
): boolean {
	if (inputs.noRowForWantOfCount !== true || !prior) return true;
	return prior.look.matchId !== truth.matchId || prior.look.episode !== truth.episode;
}

/** The text a card pinned to `pin` draws. Waiting for where it goes it
 *  names no episode, a card drawn from memory included: it keeps the
 *  show it names. Past that, a card drawn from memory keeps the text it
 *  was drawn with until the live details catch up, so the line does not
 *  step back to "Episode N" in between, and for good if they name no
 *  row for want of a count. */
export function pinnedText(pin: Pin, inputs: LookInputs): CardText | null {
	if (inputs.match === undefined) return showOnly(pin.text);
	if (pin.instant && !named(inputs)) return rememberedLine(pin.text, inputs.text);
	return inputs.text ?? pin.text;
}

/** What a card drawn once it could not be asked (`pin`) draws: its
 *  artwork until its answer's look is decided, then that look, over it,
 *  which becomes its pin (`next`). */
export function untoldDraw(
	pin: Pin,
	inputs: LookInputs,
	proxy: ProxyUrl
): { state: CardLookState; next: Pin | null } {
	const kept = { look: pin.look, instant: pin.instant, landedOver: pin.landedOver };
	if (inputs.match === undefined)
		return { state: { ...kept, text: showOnly(pin.text) }, next: null };
	const decided = decideLook(inputs, proxy);
	// Undecided, it names no episode over another episode's still: an
	// image other than the show's poster. The poster, or the
	// placeholder, shows none.
	if (!decided) {
		const poster = proxy(posterSource(inputs.match));
		const other = (pin.look.image?.src ?? poster) !== poster && pin.look.episode !== inputs.offered;
		return { state: { ...kept, text: other ? showOnly(inputs.text) : inputs.text }, next: null };
	}
	// The look it already draws, decided again: drawn as it was, a
	// remembered card at once.
	if (decided.image?.src === pin.look.image?.src && decided.episode === pin.look.episode) {
		const same = { look: decided, instant: pin.instant, landedOver: pin.landedOver };
		// Its text, as an instant pin's is read while details are out.
		return { state: { ...same, text: inputs.text }, next: { ...same, text: inputs.text } };
	}
	const landedOver = decided.image?.src === pin.look.image?.src ? null : pin.look;
	return {
		state: { look: decided, text: inputs.text, instant: false, landedOver },
		next: { look: decided, text: inputs.text, instant: false, landedOver }
	};
}

/** What a matched card draws once the backend could not be asked which
 *  episode it plays, past the waits a failed question is asked again
 *  on, or while its check is out past its bound: what it knows without
 *  that answer, never a skeleton. The look the card already draws
 *  (`kept`, one remembered from an earlier visit), so its artwork never
 *  changes late; else the show's poster, else the two-letter
 *  placeholder. Either way the row's title, naming no episode. The book
 *  pins it until the answer's look is decided
 *  ($lib/history/look-book `unanswered`). */
export function unansweredLook(
	match: KitsuAnimeRef,
	show: string,
	proxy: ProxyUrl,
	kept: KeptLook | null = null
): CardLookState {
	const text = { show, tag: null, title: null, episodeLabel: null, range: null };
	if (kept) return { ...kept, text };
	const poster = proxy(posterSource(match));
	return {
		look: {
			image: poster ? { src: poster, fallback: null } : null,
			matchId: match.id,
			episode: null
		},
		text,
		instant: false,
		landedOver: null
	};
}
