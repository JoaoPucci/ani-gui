// The page's record of which look each Continue card settled on, and
// the session's memory of the looks the cards settled on without the
// episode wait.
// The decision itself is ./card-look; this keeps its first answer, and
// lets a held-back episode still land on it.

import type { KitsuAnimeRef } from '$lib/api';
import { createStillLandings } from './still-landing';
import {
	decideLook,
	posterSource,
	type CardText,
	type LookInputs,
	type ProxyUrl,
	type SettledLook
} from './card-look';
import {
	pinnedText,
	pinOverridden,
	unansweredLook,
	untoldDraw,
	type CardLookState,
	type KeptLook,
	type Pin
} from './look-pin';

export { unansweredLook, type CardLookState, type KeptLook } from './look-pin';

/** What the session remembers about a card's final look. */
export interface RememberedCard {
	look: SettledLook;
	text: CardText | null;
}

/** The cards' remembered final looks, kept across visits to Home. */
export const sessionLooks = new Map<string, RememberedCard>();

/** Whether the row is matched to another show than `pin` draws while
 *  the card draws no match (a show still airing waiting for its
 *  schedule, say, or a card waiting for where it goes): the pin no
 *  longer describes the card. */
function matchedAway(pin: Pin, inputs: LookInputs): boolean {
	return (
		inputs.match === undefined && inputs.known !== undefined && inputs.known !== pin.look.matchId
	);
}

/** The session key for a history row: its id and the episode it records. */
export function lookKey(entry: { id: string; ep_no: string }): string {
	return `${entry.id}|${entry.ep_no}`;
}

/** The highest episode a card of the show `kitsuId`, among `entries`,
 *  offers in the look remembered for it; null for none. */
export function rememberedEpisode(
	remembered: ReadonlyMap<string, RememberedCard>,
	entries: readonly { id: string; ep_no: string }[],
	kitsuId: string
): number | null {
	let highest: number | null = null;
	for (const entry of entries) {
		const look = remembered.get(lookKey(entry))?.look;
		if (look?.matchId !== kitsuId || look.episode === null) continue;
		if (highest === null || look.episode > highest) highest = look.episode;
	}
	return highest;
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
export function createLookBook(
	proxy: ProxyUrl,
	remembered: Map<string, RememberedCard>,
	/** A card's pin was dropped: it no longer draws the show `matchId`. */
	onRelease?: (entryId: string, matchId: string | null) => void
) {
	const pins = new Map<string, Pin>();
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
		if (pin && (pinOverridden(pin, inputs) || matchedAway(pin, inputs))) {
			pins.delete(entryId);
			remembered.delete(key);
			onRelease?.(entryId, pin.look.matchId);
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

	return {
		kept,
		/** What the card `entryId` of the show `match` draws once where it
		 *  goes could not be asked ({@link unansweredLook}), from the look
		 *  it already draws. */
		unanswered(entryId: string, match: KitsuAnimeRef, show: string): CardLookState {
			const drawn = unansweredLook(match, show, proxy, kept(entryId, match.id));
			// Kept while it is asked again, the look it already drew of
			// its show included, so the card does not step back to a
			// skeleton before its answer's look is decided.
			const pin = pins.get(entryId);
			if (drawn.look && !(pin?.untold && pin.look.matchId === match.id)) {
				pins.set(entryId, {
					look: drawn.look,
					text: drawn.text,
					instant: drawn.instant,
					landedOver: drawn.landedOver,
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
			if (pin?.untold) {
				const { state, next } = untoldDraw(pin, inputs, proxy);
				if (next) pins.set(entryId, next);
				return state;
			}
			if (pin) {
				const text = pinnedText(pin, inputs);
				return { look: pin.look, text, instant: pin.instant, landedOver: pin.landedOver };
			}
			const look = decideLook(inputs, proxy);
			// Pinned with its text, so that while where it goes is asked
			// again it names the show it named (`pinnedText`).
			if (look) pins.set(entryId, { look, text: inputs.text, instant: false, landedOver: null });
			return { look, text: inputs.text, instant: false, landedOver: null };
		}
	};
}

export type LookBook = ReturnType<typeof createLookBook>;
