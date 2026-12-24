import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { followAim, jumpAimOf, reaim, type JumpAim } from './jump-aim';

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

describe('followAim', () => {
	const aim: JumpAim = { episode: 13, page: 2 };
	const reading = {
		aim,
		aimKey: 'sub',
		key: 'sub',
		answered: false,
		tilePage: 1,
		onPage: null,
		known: true,
		settled: false
	};

	it("turns to the card's page and waits on while the lookup is out", () => {
		expect(followAim(reading)).toEqual({
			aim: { episode: 13, page: 1 },
			aimKey: 'sub',
			turnTo: 1
		});
	});

	it('turns, and ends, once the lookup is over', () => {
		expect(followAim({ ...reading, settled: true })).toEqual({
			aim: null,
			aimKey: 'sub',
			turnTo: 1
		});
	});

	it('ends without turning when the other audio is picked with an answer in', () => {
		expect(followAim({ ...reading, key: 'dub', answered: true })).toEqual({
			aim: null,
			aimKey: 'dub',
			turnTo: null
		});
	});

	it('moves to the other audio, picked before any answer, and waits on its answer', () => {
		expect(followAim({ ...reading, key: 'dub', known: false })).toEqual({
			aim,
			aimKey: 'dub',
			turnTo: null
		});
	});

	it('waits where it is while the row holds no answer', () => {
		expect(followAim({ ...reading, known: false })).toEqual({ aim, aimKey: 'sub', turnTo: null });
	});

	it('turns to where the drawn row puts the episode when the lookup ends with no answer', () => {
		expect(followAim({ ...reading, known: false, settled: true })).toEqual({
			aim: null,
			aimKey: 'sub',
			turnTo: 1
		});
	});

	it('never turns while unknown and unsettled, never outlives the lookup, and always takes the key', () => {
		fc.assert(
			fc.property(
				fc.record({
					episode: fc.integer({ min: 1, max: 200 }),
					page: fc.integer({ min: 1, max: 10 })
				}),
				fc.constantFrom('sub', 'dub', null),
				fc.constantFrom('sub', 'dub', null),
				fc.boolean(),
				fc.integer({ min: 1, max: 10 }),
				fc.option(fc.integer({ min: 1, max: 10 }), { nil: null }),
				fc.boolean(),
				fc.boolean(),
				(a, aimKey, key, answered, tilePage, onPage, known, settled) => {
					const r = { aim: a, aimKey, key, answered, tilePage, onPage, known, settled };
					const next = followAim(r);
					expect(next.aimKey).toBe(key);
					if (!known && !settled) expect(next.turnTo).toBeNull();
					if (settled) expect(next.aim).toBeNull();
					if (key !== aimKey && answered)
						expect(next).toEqual({ aim: null, aimKey: key, turnTo: null });
					if (next.turnTo !== null) expect(next.turnTo).toBe(tilePage);
				}
			)
		);
	});
});

describe('jumpAimOf', () => {
	it("keeps the aim while the show's answer is out, and none once it is in", () => {
		expect(jumpAimOf(7, 2, false)).toEqual({ episode: 7, page: 2 });
		expect(jumpAimOf(7, 2, true)).toBeNull();
	});

	it('aims at the episode and page it was handed, whatever they are (property)', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 999 }), fc.integer({ min: 1, max: 50 }), (n, page) => {
				expect(jumpAimOf(n, page, true)).toBeNull();
				const aim = jumpAimOf(n, page, false);
				// The aim it keeps is one reaim leaves alone on that page.
				expect(reaim(aim, page, page)).toEqual({ aim, turnTo: null });
			})
		);
	});
});
