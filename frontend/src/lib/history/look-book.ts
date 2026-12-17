// The page's record of which look each Continue card settled on, and
// the session's memory of the looks the cards settled on without the
// episode wait.
// The decision itself is ./card-look; this keeps its first answer, and
// lets a held-back episode still land on it.

import type { KitsuAnimeRef } from '$lib/api';
import { createStillLandings } from './still-landing';
import {
	decideLook,
	offeredEpisode,
	posterSource,
	type CardText,
	type LookInputs,
	type ProxyUrl,
	type SettledLook
} from './card-look';

/** What the session remembers about a card's final look. */
export interface RememberedCard {
	look: SettledLook;
	text: CardText | null;
}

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

/** The cards' remembered final looks, kept across visits to Home. */
export const sessionLooks = new Map<string, RememberedCard>();

/** The session key for a history row: its id and the episode it records. */
export function lookKey(entry: { id: string; ep_no: string }): string {
	return `${entry.id}|${entry.ep_no}`;
}

/** A look decided for another show or another episode is no longer this card's. */
function contradicted(pin: { look: SettledLook }, inputs: LookInputs): boolean {
	const { match } = inputs;
	if (match === undefined) return false;
	if ((match?.id ?? null) !== pin.look.matchId) return true;
	return match !== null && inputs.offered !== pin.look.episode;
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

/**
 * The page's record of which look each card settled on. `look` is
 * called as the card renders; the first settled answer for a card is
 * kept, so the card does not change artwork while it offers the same
 * show and episode, but to take an episode still that lands after the
 * card settled without one (./still-landing). A look decided for another
 * show or another episode — remembered from an earlier visit, or pinned
 * before the card's offered episode moved — no longer describes the
 * card, and the card resolves afresh.
 */
export function createLookBook(proxy: ProxyUrl, remembered: Map<string, RememberedCard>) {
	const pins = new Map<
		string,
		{
			look: SettledLook;
			text: CardText | null;
			instant: boolean;
			landedOver: SettledLook | null;
			/** Drawn once where the card goes could not be asked: kept
			 *  until its answer's look is decided. */
			untold?: true;
		}
	>();
	const landings = createStillLandings();
	// Cards this page has drawn. Only a card's first draw may take its
	// look from an earlier visit: a look recorded while the card sat on
	// this page as a skeleton is this visit's answer, and it fades in.
	const seen = new Set<string>();

	function pinFor(entryId: string, key: string, inputs: LookInputs) {
		let pin = pins.get(entryId);
		const known = seen.has(entryId) ? undefined : remembered.get(key);
		seen.add(entryId);
		if (!pin && known) {
			pin = { ...known, instant: true, landedOver: null };
			pins.set(entryId, pin);
		}
		const against = pin?.untold
			? inputs.match !== undefined && (inputs.match?.id ?? null) !== pin.look.matchId
			: pin && contradicted(pin, inputs);
		if (pin && against) {
			pins.delete(entryId);
			remembered.delete(key);
			return undefined;
		}
		return pin;
	}

	/** The look the card `entryId` is pinned to for the show `matchId`,
	 *  as it draws it, if any. */
	function kept(entryId: string, matchId: string): KeptLook | null {
		const pin = pins.get(entryId);
		if (!pin || pin.look.matchId !== matchId) return null;
		return { look: pin.look, instant: pin.instant, landedOver: pin.landedOver };
	}

	/** A card drawn once it could not be asked (`pin`): its artwork
	 *  until its answer's look is decided, then that look, over it. */
	function untoldLook(
		entryId: string,
		pin: { look: SettledLook; text: CardText | null; landedOver: SettledLook | null },
		inputs: LookInputs
	): CardLookState {
		if (inputs.match === undefined)
			return { look: pin.look, text: showOnly(pin.text), instant: false, landedOver: null };
		const decided = decideLook(inputs, proxy);
		if (!decided) return { look: pin.look, text: inputs.text, instant: false, landedOver: null };
		const landedOver = decided.image?.src === pin.look.image?.src ? null : pin.look;
		pins.set(entryId, { look: decided, text: null, instant: false, landedOver });
		return { look: decided, text: inputs.text, instant: false, landedOver };
	}

	return {
		kept,
		/** What the card `entryId` of the show `match` draws once where it
		 *  goes could not be asked ({@link unansweredLook}), from the look
		 *  it already draws. */
		unanswered(entryId: string, match: KitsuAnimeRef, show: string): CardLookState {
			const drawn = unansweredLook(match, show, proxy, kept(entryId, match.id));
			// Kept while it is asked again, so the card does not step back
			// to a skeleton before its answer's look is decided.
			if (drawn.look && pins.get(entryId)?.look.matchId !== match.id) {
				pins.set(entryId, {
					look: drawn.look,
					text: drawn.text,
					instant: false,
					landedOver: null,
					untold: true
				});
			}
			seen.add(entryId);
			return drawn;
		},
		look(entryId: string, key: string, inputs: LookInputs): CardLookState {
			const pin = pinFor(entryId, key, inputs);
			// The final look the details settle on, cap or no cap, is
			// what the next visit should draw.
			const truth = decideLook({ ...inputs, capReached: false }, proxy);
			if (truth) remembered.set(key, { look: truth, text: inputs.text });
			const poster = proxy(posterSource(inputs.match));
			const still = landings.observe(entryId, truth, pin?.look ?? null, poster);
			if (pin && still) {
				pin.landedOver = pin.look;
				pin.look = still;
			}
			if (pin?.untold) return untoldLook(entryId, pin, inputs);
			if (pin) {
				// A card waiting for where it goes names no episode, a card
				// drawn from memory included: it keeps its artwork, and the
				// show it names. Past that, a card drawn from memory keeps
				// the text it was drawn with until the live details catch
				// up, so the line does not step back to "Episode N" in
				// between.
				const text =
					inputs.match === undefined
						? showOnly(pin.text)
						: pin.instant && !detailsIn(inputs)
							? rememberedLine(pin.text, inputs.text)
							: (inputs.text ?? pin.text);
				return { look: pin.look, text, instant: pin.instant, landedOver: pin.landedOver };
			}
			const look = decideLook(inputs, proxy);
			if (look) pins.set(entryId, { look, text: null, instant: false, landedOver: null });
			return { look, text: inputs.text, instant: false, landedOver: null };
		}
	};
}

export type LookBook = ReturnType<typeof createLookBook>;

/** A card's look as it draws it, without its text. */
export type KeptLook = Omit<CardLookState, 'text'>;

/** What a matched card draws once the backend could not be asked which
 *  episode it plays, past the waits a failed question is asked again
 *  on: what it knows without that answer, never a skeleton. The look
 *  the card already draws (`kept`, one remembered from an earlier
 *  visit), so its artwork never changes late; else the show's poster,
 *  else the two-letter placeholder. Either way the row's title, naming
 *  no episode. Nothing is pinned or remembered: once the answer lands,
 *  the card draws through the book as any card does. */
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
