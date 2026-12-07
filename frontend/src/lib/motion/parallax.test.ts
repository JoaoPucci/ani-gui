// The hero's scroll parallax on Home and on a show's page.
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { followScroll, heroParallaxTransform, type ScrollSource } from './parallax';

const offsetOf = (transform: string) =>
	Number(/translate3d\(0, (-?[\d.]+)px, 0\)/.exec(transform)?.[1]);

describe('heroParallaxTransform', () => {
	it('drifts a quarter of the scroll, up to 80px, while motion is on', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 10_000 }), fc.boolean(), (y, isCover) => {
				expect(offsetOf(heroParallaxTransform(y, isCover, false))).toBeCloseTo(
					Math.min(y * 0.25, 80)
				);
			})
		);
	});

	it('holds still under reduced motion, however far the page scrolls', () => {
		fc.assert(
			fc.property(fc.integer({ min: 0, max: 10_000 }), fc.boolean(), (y, isCover) => {
				expect(heroParallaxTransform(y, isCover, true)).toBe(
					heroParallaxTransform(0, isCover, false)
				);
			})
		);
	});

	it('keeps the bleed scale, which does not move', () => {
		expect(heroParallaxTransform(400, true, true)).toBe('translate3d(0, 0px, 0) scale(1.02)');
		expect(heroParallaxTransform(400, false, true)).toBe('translate3d(0, 0px, 0) scale(1.15)');
		expect(heroParallaxTransform(40, true, false)).toBe('translate3d(0, 10px, 0) scale(1.02)');
	});
});

describe('followScroll', () => {
	/** A window that scrolls when told to. */
	function fakeWindow() {
		const listeners = new Set<() => void>();
		const passive: boolean[] = [];
		const win: ScrollSource & { scrollY: number } = {
			scrollY: 0,
			addEventListener: (_type, listener, options) => {
				listeners.add(listener);
				passive.push(options?.passive === true);
			},
			removeEventListener: (_type, listener) => {
				listeners.delete(listener);
			}
		};
		const scrollTo = (y: number) => {
			win.scrollY = y;
			for (const l of [...listeners]) l();
		};
		return { win, scrollTo, listeners, passive };
	}

	it('reports where the window is at once, then after every scroll', () => {
		const { win, scrollTo } = fakeWindow();
		win.scrollY = 120;
		const seen: number[] = [];
		followScroll(win, (y) => seen.push(y));
		expect(seen).toEqual([120]);
		scrollTo(300);
		scrollTo(0);
		expect(seen).toEqual([120, 300, 0]);
	});

	it('listens passively, so it never holds a scroll back', () => {
		const { win, passive } = fakeWindow();
		followScroll(win, () => {});
		expect(passive).toEqual([true]);
	});

	it('stops reporting, and lets go of the window, once stopped', () => {
		const { win, scrollTo, listeners } = fakeWindow();
		const seen: number[] = [];
		const stop = followScroll(win, (y) => seen.push(y));
		stop();
		scrollTo(500);
		expect(seen).toEqual([0]);
		expect(listeners.size).toBe(0);
	});
});
