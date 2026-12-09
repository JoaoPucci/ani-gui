/**
 * The adapter between the top bar and `./fold`: a Svelte action on the
 * bar that takes the fold's steps one at a time, writing them on the
 * bar as `data-fold`, reads the row after each, and keeps the first
 * count at which the show's title has its minimum. `data-rows` says
 * how many rows the bar then draws, for what is laid out under it.
 *
 * It settles when the bar changes width, when anything in the row
 * changes (a label's text, an item coming or going, the search's
 * state), and when the minimum or the page changes. All of it runs
 * between two paints: a step that is tried and dropped is never drawn.
 *
 * It gives steps back (`kept` in `./fold`) only where the row may have
 * room for good: the bar's width changed, or the trail changed on
 * another page than the one it last settled the trail for. Anything
 * else may take another step but gives none back: a download's speed,
 * the update badge or the account's chip coming and going, and the
 * player's trail naming the next episode in place. The page does not
 * move by a row under a show while it plays.
 *
 * What it watches is chosen so the fold does not change it. The bar's
 * width is read off a sentinel that spans the bar and is no taller than
 * nothing (`.topbar-measure`), and the rest through the DOM's changes,
 * not the items' sizes: a resize observer on an item the fold resizes
 * would hear the fold's own writes, which the browser reports as a
 * loop. The bar's width does not change with the page's height: the
 * page keeps its scrollbar's gutter whether it scrolls or not. A change
 * of the items' letter spacing alone (no text, no element, no width) is
 * not heard; the app draws in the machine's own faces, which do not
 * load after the page.
 */
import type { RowReading } from './fold';

export interface FoldParams {
	/** The title's minimum, in rem. */
	minRem: number;
	/** The page the bar is on (its path). */
	page?: string;
}

type Observer = { observe(el: Element): void; disconnect(): void };
type Mutations = {
	observe(target: Node, options: MutationObserverInit): void;
	disconnect(): void;
};

/** What the action needs from the page, injectable so its wiring runs
 *  under a test without a layout engine. */
export interface FoldDeps {
	Resize?: new (cb: () => void) => Observer;
	Mutation?: new (cb: (records: MutationRecord[]) => void) => Mutations;
	/** Runs `fn` once the change under way is done: a microtask, which
	 *  runs before the next paint. */
	later?: (fn: () => void) => void;
	/** Reads the row as it is laid out now. */
	read?: (bar: HTMLElement) => RowReading;
	/** The root font size, in px. */
	rem?: () => number;
}

/** Svelte action: folds the top bar's row. Until the fold arrives, it
 *  does nothing. */
export function foldRow(bar: HTMLElement, initial: FoldParams, given: FoldDeps = {}) {
	void bar;
	void initial;
	void given;
	return {
		update(next: FoldParams) {
			void next;
		},
		destroy() {}
	};
}
