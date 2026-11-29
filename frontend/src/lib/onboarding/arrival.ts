/**
 * Which tip the host shows next, and what its closing does: a tip
 * asked for on demand ($./on-demand: a Debug preview, or a walkthrough
 * a "Show me how" asked for) before the pending tip whose place has
 * settled ($./gate). Showing a tip asked for takes the request off,
 * closing it marks nothing seen, and one that gives way (a dialog,
 * fullscreen, a page change) is asked for again, as it was, so it
 * never comes back as the real tip. A tip closed for good, either
 * kind, is the visit's one tip. Rendering: the host
 * ($./OnboardHost.svelte) passes the store and the screen in.
 */
import type { OnboardingTip } from '$lib/api';
import { arrivingNow, type ScreenNow } from './gate';
import { armedNow } from './on-demand';

/** The parts of the tips' store ($./tips.svelte) an arrival uses. */
export interface ArrivalStore {
	readonly tips: readonly OnboardingTip[];
	readonly armed: OnboardingTip | null;
	readonly armedAs: 'preview' | 'guide';
	disarm(): void;
	rearm(tip: OnboardingTip, as: 'preview' | 'guide'): void;
	markSeen(id: string): void;
}

export interface Choice {
	tip: OnboardingTip;
	/** Asked for on demand, not offered. */
	asked: boolean;
}

/** The tip to show now, or none. */
export function chooseArrival(store: ArrivalStore, now: ScreenNow): Choice | null {
	const asked = armedNow(store.armed, now);
	if (asked) return { tip: asked, asked: true };
	const tip = arrivingNow(store.tips, now);
	return tip ? { tip, asked: false } : null;
}

export interface Arrival {
	/** How the tip shows: as asked for, or as the offered tip. */
	shownAs: 'preview' | 'guide' | 'tip';
	/** The session's seen write: a tip asked for sends none. */
	markSeen(id: string): void;
	/** The session closed, seen or not. */
	closed(seen: boolean): void;
}

/** A chosen tip comes up: a request is taken off, and the closing
 *  hooks are fixed. `visitClosed` runs when the tip closes for good. */
export function beginArrival(
	store: ArrivalStore,
	choice: Choice,
	visitClosed: () => void
): Arrival {
	const { tip, asked } = choice;
	const as = store.armedAs;
	if (asked) store.disarm();
	return {
		shownAs: asked ? as : 'tip',
		markSeen: (id) => {
			if (!asked) store.markSeen(id);
		},
		closed: (seen) => {
			if (seen) visitClosed();
			else if (asked) store.rearm(tip, as);
		}
	};
}
