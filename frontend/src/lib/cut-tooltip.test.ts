// A label's tooltip is its whole text while the label is cut, and
// nothing while it shows whole.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isCut, tooltipWhenCut } from './cut-tooltip';

/** A label whose content and box widths the test sets: the part of an
 *  element the action reads and writes, with no layout engine under it. */
function label(scrollWidth: number, clientWidth: number) {
	const size = { scrollWidth, clientWidth };
	const attributes = new Map<string, string>();
	const node = {
		get scrollWidth() {
			return size.scrollWidth;
		},
		get clientWidth() {
			return size.clientWidth;
		},
		setAttribute: (name: string, value: string) => void attributes.set(name, value),
		removeAttribute: (name: string) => void attributes.delete(name),
		getAttribute: (name: string) => attributes.get(name) ?? null,
		hasAttribute: (name: string) => attributes.has(name)
	} as unknown as HTMLElement;
	return { node, size };
}

/** A resize observer the test fires by hand. */
function observers() {
	const made: { cb: () => void; observed: Element[]; disconnected: boolean }[] = [];
	class Observer {
		private record: (typeof made)[number];
		constructor(cb: () => void) {
			this.record = { cb, observed: [], disconnected: false };
			made.push(this.record);
		}
		observe(el: Element) {
			this.record.observed.push(el);
		}
		disconnect() {
			this.record.disconnected = true;
		}
	}
	return {
		Observer,
		made,
		resized(el: Element) {
			for (const r of made) if (!r.disconnected && r.observed.includes(el)) r.cb();
		}
	};
}

describe('isCut', () => {
	it('is true exactly when the content is wider than the box', () => {
		fc.assert(
			fc.property(fc.nat(10_000), fc.nat(10_000), (content, box) => {
				expect(isCut(content, box)).toBe(content > box);
			})
		);
	});

	it('is false for a box with no layout, where both are zero', () => {
		expect(isCut(0, 0)).toBe(false);
	});
});

describe('tooltipWhenCut', () => {
	it('gives a cut label its whole text as a tooltip', () => {
		const { node } = label(260, 100);
		tooltipWhenCut(node, 'Frieren: Beyond Journey’s End', observers());
		expect(node.getAttribute('title')).toBe('Frieren: Beyond Journey’s End');
	});

	it('gives a label that shows whole none', () => {
		const { node } = label(60, 60);
		tooltipWhenCut(node, 'Settings', observers());
		expect(node.hasAttribute('title')).toBe(false);
	});

	it('follows the label as its box changes', () => {
		const { node, size } = label(260, 260);
		const page = observers();
		tooltipWhenCut(node, 'Frieren', page);
		expect(node.hasAttribute('title')).toBe(false);

		size.clientWidth = 90;
		page.resized(node);
		expect(node.getAttribute('title')).toBe('Frieren');

		size.clientWidth = 260;
		page.resized(node);
		expect(node.hasAttribute('title')).toBe(false);
	});

	// Svelte tells an action of its new parameter before the element
	// holds the new text, so the label is read once the page has caught
	// up: `later` here is that moment, run by hand.
	function page() {
		const pending: (() => void)[] = [];
		return {
			later: (read: () => void) => void pending.push(read),
			caughtUp() {
				for (const read of pending.splice(0)) read();
			}
		};
	}

	it('follows the label’s text, read once the label holds it', () => {
		const { node, size } = label(260, 100);
		const p = page();
		const action = tooltipWhenCut(node, 'One long title', p);
		action.update('Another long title');
		// Not yet: the label still holds the old text.
		expect(node.getAttribute('title')).toBe('One long title');
		p.caughtUp();
		expect(node.getAttribute('title')).toBe('Another long title');

		// A new text that fits takes the tooltip away.
		action.update('Short');
		size.scrollWidth = 80;
		p.caughtUp();
		expect(node.hasAttribute('title')).toBe(false);
	});

	it('gives a text that grew past its box a tooltip with no resize to say so', () => {
		// "Anime" while the show loads, then the show's title, in a label
		// whose box was already at its cap.
		const { node, size } = label(100, 100);
		const p = page();
		const action = tooltipWhenCut(node, 'Anime', p);
		expect(node.hasAttribute('title')).toBe(false);
		action.update('Frieren: Beyond Journey’s End');
		size.scrollWidth = 260;
		p.caughtUp();
		expect(node.getAttribute('title')).toBe('Frieren: Beyond Journey’s End');
	});

	it('reads nothing for a label that went before the page caught up', () => {
		const { node, size } = label(100, 100);
		const p = page();
		const action = tooltipWhenCut(node, 'Anime', p);
		action.update('Frieren: Beyond Journey’s End');
		size.scrollWidth = 260;
		action.destroy();
		p.caughtUp();
		expect(node.hasAttribute('title')).toBe(false);
	});

	it('waits one turn of the page’s own queue when no other moment is given', async () => {
		// With nothing given for `later`, the read rides a microtask: after
		// the code that changed the label, before anything is painted.
		const { node, size } = label(100, 100);
		const action = tooltipWhenCut(node, 'Anime', {});
		action.update('Frieren: Beyond Journey’s End');
		size.scrollWidth = 260;
		expect(node.hasAttribute('title')).toBe(false);
		await Promise.resolve();
		expect(node.getAttribute('title')).toBe('Frieren: Beyond Journey’s End');
	});

	it('stops watching when the label goes', () => {
		const { node, size } = label(260, 260);
		const page = observers();
		const action = tooltipWhenCut(node, 'Frieren', page);
		action.destroy();
		expect(page.made.map((r) => r.disconnected)).toEqual([true]);
		size.clientWidth = 90;
		page.resized(node);
		expect(node.hasAttribute('title')).toBe(false);
	});

	it('reads the label once where the page has no resize observer', () => {
		const { node } = label(260, 100);
		const action = tooltipWhenCut(node, 'Frieren', {});
		expect(node.getAttribute('title')).toBe('Frieren');
		action.destroy();
	});

	it('uses the page’s own resize observer when none is given', () => {
		const real = globalThis.ResizeObserver;
		const page = observers();
		globalThis.ResizeObserver = page.Observer as unknown as typeof ResizeObserver;
		try {
			const { node } = label(260, 100);
			tooltipWhenCut(node, 'Frieren');
			expect(page.made.map((r) => r.observed)).toEqual([[node]]);
		} finally {
			globalThis.ResizeObserver = real;
		}
	});
});
