/**
 * The account chip's tooltip: the button's own name, there while the
 * chip shows less of the account's name than the whole of it. The name
 * is cut where it is longer than the chip's cap, and not drawn at all
 * where the top bar has folded the chip to its picture to make room for
 * the show's title ($lib/topbar/fold). Either way a mouse reader can
 * still read whose account it is; a screen reader has it in the
 * button's name throughout, and the tooltip says the same words, so it
 * adds nothing to hear.
 *
 * Whether the name shows whole is the layout's answer, read off the
 * name's box, again whenever that box changes (folding it away takes
 * its box to nothing) and once the chip holds a new name.
 */
import { isCut } from '$lib/cut-tooltip';

type ResizeObserverLike = { observe(el: Element): void; disconnect(): void };

/** What watching the name needs from the page, injectable so the
 *  wiring runs under a test without a layout engine. */
export interface ChipTooltipDeps {
	Observer?: new (cb: () => void) => ResizeObserverLike;
	/** Runs `read` once the page has caught up with a change. */
	later?: (read: () => void) => void;
}

/** Whether `name` shows less than it holds: not drawn, or cut. */
export function nameHidden(name: HTMLElement | null): boolean {
	if (!name || name.getClientRects().length === 0) return true;
	return isCut(name.scrollWidth, name.clientWidth);
}

/**
 * Svelte action on the chip's button: keeps `title` on it equal to
 * `label` while its `.account-chip-name` shows less than the whole
 * name, and off it while the name shows whole.
 */
export function chipNameTooltip(
	button: HTMLElement,
	label: string,
	deps: ChipTooltipDeps = { Observer: globalThis.ResizeObserver }
) {
	let text = label;
	let gone = false;
	const later = deps.later ?? ((read: () => void) => queueMicrotask(read));
	const name = () => button.querySelector<HTMLElement>('.account-chip-name');
	const sync = () => {
		if (nameHidden(name())) button.setAttribute('title', text);
		else button.removeAttribute('title');
	};
	const observer = deps.Observer ? new deps.Observer(sync) : null;
	const watched = name();
	if (watched) observer?.observe(watched);
	sync();
	return {
		update(next: string) {
			text = next;
			later(() => {
				if (!gone) sync();
			});
		},
		destroy() {
			gone = true;
			observer?.disconnect();
		}
	};
}
