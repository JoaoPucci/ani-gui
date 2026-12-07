/**
 * A tooltip for a one-line label that ellipsises: the label's whole
 * text, there only while the label is cut. A label that shows whole
 * says nothing twice.
 *
 * Whether a label is cut is the layout's answer (the row's width, the
 * face, the label's own cap), so it is read off the element and read
 * again whenever the element's box changes, and once the element
 * holds a new text.
 */

/** Whether a one-line box shows less than it holds: its content is
 *  wider than the box. */
export function isCut(scrollWidth: number, clientWidth: number): boolean {
	return scrollWidth > clientWidth;
}

type ResizeObserverLike = { observe(el: Element): void; disconnect(): void };

/** What watching a label needs from the page, injectable so the wiring
 *  runs under a test without a layout engine. */
export interface CutTooltipDeps {
	/** Absent where the page has none: the label is then read when it
	 *  is mounted and when its text changes, and not on a resize. */
	Observer?: new (cb: () => void) => ResizeObserverLike;
	/** Runs `read` once the page has caught up with a change. The
	 *  page's own is a microtask, which runs after the update that is
	 *  under way. */
	later?: (read: () => void) => void;
}

/**
 * Svelte action: keeps `title` on `node` equal to `text` while `node`
 * is cut, and off it while `node` shows whole. Reads the node now,
 * when its box resizes, and after `text` changes. After, not when:
 * Svelte tells an action of its new parameter before the element holds
 * the new text, so a read made on the spot would measure the old one.
 */
export function tooltipWhenCut(
	node: HTMLElement,
	text: string,
	deps: CutTooltipDeps = { Observer: globalThis.ResizeObserver }
) {
	let label = text;
	let gone = false;
	const later = deps.later ?? ((read: () => void) => queueMicrotask(read));
	const sync = () => {
		if (isCut(node.scrollWidth, node.clientWidth)) node.setAttribute('title', label);
		else node.removeAttribute('title');
	};
	const observer = deps.Observer ? new deps.Observer(sync) : null;
	observer?.observe(node);
	sync();
	return {
		update(next: string) {
			label = next;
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
