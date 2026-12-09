// A click that waits for an answer acts on it only while it still
// holds the page.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { actWhenHeld, pageActions, whileHeld } from './held';

describe('whileHeld', () => {
	it('hands back what is known at once, in the same turn, held or not', () => {
		expect(whileHeld(7, () => false)).toBe(7);
		expect(whileHeld(null, () => true)).toBeNull();
	});

	it('hands back what lands while the action still holds the page', async () => {
		await expect(whileHeld(Promise.resolve(7), () => true)).resolves.toBe(7);
	});

	it('drops what lands once the action no longer holds the page', async () => {
		let held = true;
		const landed = whileHeld(Promise.resolve(7), () => held);
		held = false;
		await expect(landed).resolves.toBeNull();
	});

	it('asks whether the action holds the page when the answer lands, not before', async () => {
		await fc.assert(
			fc.asyncProperty(fc.integer(), fc.boolean(), fc.boolean(), async (value, before, after) => {
				let held = before;
				const landed = whileHeld(Promise.resolve(value), () => held);
				held = after;
				expect(await landed).toBe(after ? value : null);
			})
		);
	});
});

describe('pageActions', () => {
	function page() {
		const state = { visit: 1, gone: false, place: 5 as unknown, epoch: 0 };
		const actions = pageActions({
			visit: () => state.visit,
			gone: () => state.gone,
			place: () => state.place,
			claim: () => {
				const at = state.epoch;
				return () => state.epoch === at;
			}
		});
		return { state, actions };
	}

	it('holds a click while nothing happened since', () => {
		const { actions } = page();
		expect(actions.click()()).toBe(true);
	});

	it('lets a click go once the visit, the place or the page changed, or a navigation started', () => {
		for (const change of [
			(s: ReturnType<typeof page>['state']) => (s.visit = 2),
			(s: ReturnType<typeof page>['state']) => (s.place = 6),
			(s: ReturnType<typeof page>['state']) => (s.gone = true),
			(s: ReturnType<typeof page>['state']) => (s.epoch = 1)
		]) {
			const { state, actions } = page();
			const holds = actions.click();
			change(state);
			expect(holds()).toBe(false);
		}
	});

	it('lets a click go once a later click was made or an action started', () => {
		const { actions } = page();
		const first = actions.click();
		const second = actions.click();
		expect(first()).toBe(false);
		expect(second()).toBe(true);
		actions.started();
		expect(second()).toBe(false);
	});

	it('reads no place for a page that names none', () => {
		const actions = pageActions({ visit: () => 1, gone: () => false, claim: () => () => true });
		expect(actions.click()()).toBe(true);
	});

	it('holds only the latest of any run of clicks and actions, while nothing else changed', () => {
		fc.assert(
			fc.property(fc.array(fc.boolean(), { minLength: 1, maxLength: 12 }), (steps) => {
				const { actions } = page();
				const clicks: (() => boolean)[] = [];
				for (const isClick of steps) {
					if (isClick) clicks.push(actions.click());
					else actions.started();
				}
				const lastIsClick = steps[steps.length - 1];
				clicks.forEach((holds, i) => {
					expect(holds()).toBe(lastIsClick && i === clicks.length - 1);
				});
			})
		);
	});
});

describe('actWhenHeld', () => {
	it('acts on what is known at once, in the same turn, taking no click', () => {
		const act = vi.fn();
		const click = vi.fn(() => () => false);
		actWhenHeld(7, () => Promise.resolve(8), click, act);
		expect(act).toHaveBeenCalledWith(7);
		expect(click).not.toHaveBeenCalled();
	});

	it('acts on what lands, an answer of nothing included, while the click holds', async () => {
		const act = vi.fn();
		actWhenHeld<number>(
			undefined,
			() => Promise.resolve(undefined),
			() => () => true,
			act
		);
		expect(act).not.toHaveBeenCalled();
		await vi.waitFor(() => expect(act).toHaveBeenCalledWith(undefined));
	});

	it('acts on nothing once the click no longer holds when the answer lands', async () => {
		let held = true;
		const act = vi.fn();
		let land!: (v: number) => void;
		actWhenHeld<number>(
			undefined,
			() => new Promise((r) => (land = r)),
			() => () => held,
			act
		);
		held = false;
		land(8);
		await new Promise((r) => setTimeout(r, 0));
		expect(act).not.toHaveBeenCalled();
	});
});
