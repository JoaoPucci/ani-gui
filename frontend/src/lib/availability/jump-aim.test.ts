import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { reaim, type JumpAim } from './jump-aim';

describe('reaim', () => {
	it('does nothing without an aim', () => {
		expect(reaim(null, 2, 1)).toEqual({ aim: null, turnTo: null });
	});

	it('stays while the card is on the page the jump turned to', () => {
		const aim = { episode: 6, page: 2 };
		expect(reaim(aim, 2, 2)).toEqual({ aim, turnTo: null });
	});

	it("turns to the card's page while the strip is where the jump left it", () => {
		expect(reaim({ episode: 6, page: 2 }, 1, 2)).toEqual({
			aim: { episode: 6, page: 1 },
			turnTo: 1
		});
	});

	it('turns where the page does not say where the strip is', () => {
		expect(reaim({ episode: 13, page: 2 }, 1, null)).toEqual({
			aim: { episode: 13, page: 1 },
			turnTo: 1
		});
	});

	it('is dropped once the strip is elsewhere, and turns nowhere', () => {
		expect(reaim({ episode: 6, page: 2 }, 1, 3)).toEqual({ aim: null, turnTo: null });
	});

	it('turns only to the card page, only from the page it aimed at, and keeps its episode', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 50 }),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 1, max: 20 }),
				fc.option(fc.integer({ min: 1, max: 20 }), { nil: null }),
				(episode, page, tilePage, onPage) => {
					const aim: JumpAim = { episode, page };
					const next = reaim(aim, tilePage, onPage);
					if (next.turnTo !== null) {
						expect(next.turnTo).toBe(tilePage);
						expect(next.aim).toEqual({ episode, page: tilePage });
						expect(onPage === null || onPage === page).toBe(true);
					}
					if (tilePage === page) expect(next).toEqual({ aim, turnTo: null });
					if (next.aim !== null) expect(next.aim.episode).toBe(episode);
					// Asked again with what it became, it rests.
					if (next.aim !== null)
						expect(reaim(next.aim, tilePage, next.turnTo ?? onPage).turnTo).toBeNull();
				}
			)
		);
	});
});
