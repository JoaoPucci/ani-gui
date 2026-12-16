// A click that waits for an answer acts on it only while it still
// holds the page.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { actWhenHeld, pageActions } from './held';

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

describe('pageActions — the page acting on its own', () => {
	const open = () => {
		const state = { visit: 1, gone: false };
		const actions = pageActions({
			visit: () => state.visit,
			gone: () => state.gone,
			claim: () => () => true
		});
		return { state, actions };
	};

	it('holds while nothing happened since, and lets go as a click does', () => {
		const { state, actions } = open();
		const own = actions.automatic();
		expect(own()).toBe(true);
		state.visit = 2;
		expect(own()).toBe(false);
	});

	it('passes over no click still waiting', () => {
		const { actions } = open();
		const viewer = actions.click();
		actions.automatic();
		expect(viewer()).toBe(true);
	});

	it('is passed over by any click or action since', () => {
		for (const later of [
			(a: ReturnType<typeof open>['actions']) => a.click(),
			(a: ReturnType<typeof open>['actions']) => a.started()
		]) {
			const { actions } = open();
			const own = actions.automatic();
			later(actions);
			expect(own()).toBe(false);
		}
	});

	it("leaves every click's hold as it was, whenever the page acts on its own", () => {
		fc.assert(
			fc.property(
				fc.array(fc.constantFrom('click', 'started', 'automatic'), { maxLength: 12 }),
				(steps) => {
					const { actions } = open();
					const clicks: (() => boolean)[] = [];
					for (const step of steps) {
						if (step === 'click') clicks.push(actions.click());
						else if (step === 'started') actions.started();
						else actions.automatic();
					}
					const viewers = steps.filter((s) => s !== 'automatic');
					const lastIsClick = viewers[viewers.length - 1] === 'click';
					clicks.forEach((holds, i) => {
						expect(holds()).toBe(lastIsClick && i === clicks.length - 1);
					});
				}
			)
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

describe('actWhenHeld — busy while it waits', () => {
	it('waits busy for what lands, ending the wait before it acts, and not at all for what is known', async () => {
		const log: string[] = [];
		const waiting = () => {
			log.push('begin');
			return () => log.push('end');
		};
		actWhenHeld(
			7,
			() => Promise.resolve(8),
			() => () => true,
			() => log.push('act'),
			waiting
		);
		expect(log).toEqual(['act']);
		log.length = 0;
		actWhenHeld<number>(
			undefined,
			() => Promise.resolve(9),
			() => () => true,
			() => log.push('act'),
			waiting
		);
		expect(log).toEqual(['begin']);
		await vi.waitFor(() => expect(log).toEqual(['begin', 'end', 'act']));
	});

	it('ends the wait of a click that no longer holds, which acts on nothing', async () => {
		const log: string[] = [];
		actWhenHeld<number>(
			undefined,
			() => Promise.resolve(9),
			() => () => false,
			() => log.push('act'),
			() => {
				log.push('begin');
				return () => log.push('end');
			}
		);
		await vi.waitFor(() => expect(log).toEqual(['begin', 'end']));
	});
});
