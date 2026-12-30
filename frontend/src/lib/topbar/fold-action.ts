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
 * room for good: the bar's width changed, or another page has its
 * trail. Anything else may take another step but gives none back: a
 * download's speed, the update badge or the account's chip coming and
 * going, a trail drawn on the way to a page, and the player's trail
 * naming the next episode in place. The page does not move by a row
 * under a show while it plays.
 *
 * What it watches is chosen so the fold does not change it. The bar's
 * width is read off a sentinel that spans the bar and is no taller than
 * nothing (`.topbar-measure`), and the rest through the DOM's changes,
 * not the items' sizes: a resize observer on an item the fold resizes
 * would hear the fold's own writes, which the browser reports as a
 * loop. The bar's width does not change with the page's height: the
 * page keeps its scrollbar's gutter whether it scrolls or not. A change
 * of the items' letter spacing alone (no text, no element, no width) is
 * not heard, nor is a face landing: the faces the app ships are loaded
 * before the first render ($lib/design/load-faces), so within that
 * load's bound none lands after the page.
 */
import { FOLD_ORDER, foldAttr, kept, rowsFor, settle, type RowReading } from './fold';
import { heard } from './row-changes';
import { readRow } from './row-reading';

export interface FoldParams {
	/** The title's minimum, in rem. */
	minRem: number;
	/** The page the bar is on (its path), handed over once the layout
	 *  has reset the trail for it: another page settles the bar with
	 *  steps given back, a trail changing in place does not. */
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

function defaults(): Required<FoldDeps> {
	return {
		Resize: globalThis.ResizeObserver,
		Mutation: globalThis.MutationObserver,
		later: (fn) => queueMicrotask(fn),
		read: readRow,
		rem: () => Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
	};
}

/** Svelte action: folds the top bar's row until the title has its
 *  minimum, and again whenever the row changes. */
export function foldRow(bar: HTMLElement, initial: FoldParams, given: FoldDeps = defaults()) {
	const deps = { ...defaults(), ...given };
	let params = initial;
	let queued = false;
	// Whether the settle queued may give steps back (`kept`).
	let mayUnfold = false;
	let taken = 0;
	let gone = false;

	const write = (applied: number) => {
		const fold = foldAttr(applied);
		if (bar.dataset.fold !== fold) bar.dataset.fold = fold;
	};
	const run = (unfold = true) => {
		queued = false;
		mayUnfold = false;
		if (gone) return;
		const minPx = params.minRem * deps.rem();
		// Without a trail there is no row to move it to.
		const limit = bar.querySelector('.crumbs') ? FOLD_ORDER.length : FOLD_ORDER.length - 1;
		const out = settle(
			(n) => {
				write(n);
				return deps.read(bar);
			},
			minPx,
			limit
		);
		taken = Math.min(kept(out.applied, taken, unfold), limit);
		write(taken);
		const rows = String(rowsFor(taken));
		if (bar.dataset.rows !== rows) bar.dataset.rows = rows;
	};
	const schedule = (unfold: boolean) => {
		mayUnfold ||= unfold;
		if (queued || gone) return;
		queued = true;
		deps.later(() => run(mayUnfold));
	};

	const sentinel = bar.querySelector('.topbar-measure');
	const resize = deps.Resize ? new deps.Resize(() => run()) : null;
	if (sentinel) resize?.observe(sentinel);

	const mutations = deps.Mutation
		? new deps.Mutation((records) => {
				if (heard(records).row) schedule(false);
			})
		: null;
	mutations?.observe(bar, {
		subtree: true,
		childList: true,
		characterData: true,
		attributes: true,
		attributeFilter: ['class', 'placeholder', 'hidden']
	});
	run();

	return {
		update(next: FoldParams) {
			// Svelte calls this whenever what the parameters read changes:
			// only a new minimum or a new page settles. A new page arrives
			// in the update that writes its trail, so its settle waits for
			// that update to be done.
			if (next.minRem === params.minRem && next.page === params.page) return;
			const elsewhere = next.page !== params.page;
			params = next;
			if (elsewhere) schedule(true);
			else run();
		},
		destroy() {
			gone = true;
			resize?.disconnect();
			mutations?.disconnect();
			delete bar.dataset.fold;
			delete bar.dataset.rows;
		}
	};
}
