import { afterEach, describe, expect, it } from 'vitest';
import {
	FINISHED_REMAINING_S,
	MAX_POSITIONS,
	RESUME_MIN_S,
	clearAllPositions,
	clearPosition,
	clearRowPositions,
	clearShowPositions,
	keptEpisodes,
	leftPartWay,
	markStarted,
	movePosition,
	readKept,
	readPosition,
	savePosition,
	snapshotPositions,
	type PositionStorage
} from './watch-position';
import { recoveryResume } from './resume-after-recovery';

function memory(): PositionStorage & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (k) => data.get(k) ?? null,
		setItem: (k, v) => void data.set(k, v)
	};
}

describe('watch position', () => {
	it('reads back where an episode was left', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		expect(readPosition('42', 3, s)).toBe(612.4);
		expect(readPosition('42', 4, s)).toBeNull();
		expect(readPosition('7', 3, s)).toBeNull();
	});

	it('keeps an episode left at its start as started, to start over', () => {
		// Its watched mark is already written, so forgetting it would
		// make Continue skip the episode the viewer barely began.
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		savePosition('42', 3, RESUME_MIN_S - 1, 1420, s);
		expect(readPosition('42', 3, s)).toBe(0);
	});

	it('keeps a point in the first seconds of a short stream as started, not finished', () => {
		// A 60-second stream left at 5 s is within 90 s of its end, but
		// a point in the first seconds is a start over, never a finish.
		const s = memory();
		savePosition('42', 3, 5, 60, s);
		expect(readPosition('42', 3, s)).toBe(0);
	});

	it('marks an episode started without moving a point already kept', () => {
		const s = memory();
		markStarted('42', 3, s);
		expect(readPosition('42', 3, s)).toBe(0);
		savePosition('42', 4, 612.4, 1420, s);
		markStarted('42', 4, s);
		expect(readPosition('42', 4, s)).toBe(612.4);
	});

	it('forgets an episode left in its last minutes, as finished', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		savePosition('42', 3, 1420 - FINISHED_REMAINING_S + 1, 1420, s);
		expect(readPosition('42', 3, s)).toBeNull();
	});

	it('keeps a position whose length is not known yet', () => {
		const s = memory();
		savePosition('42', 3, 612.4, Number.NaN, s);
		expect(readPosition('42', 3, s)).toBe(612.4);
	});

	it('clears an episode', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		clearPosition('42', 3, s);
		expect(readPosition('42', 3, s)).toBeNull();
	});

	it("forgets every kept episode of one show, and only that show's", () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		savePosition('42', 4, 100, 1420, s);
		savePosition('420', 3, 200, 1420, s);
		clearShowPositions('42', s);
		expect(readPosition('42', 3, s)).toBeNull();
		expect(readPosition('42', 4, s)).toBeNull();
		expect(readPosition('420', 3, s)).toBe(200);
	});

	it("forgetting a show's episodes forgets a recovery's pending point for it too", () => {
		// A recovery that began before the viewer left still holds where
		// the stream stood; forgotten positions include it.
		const s = memory();
		recoveryResume.capture('42', 3, 700);
		clearShowPositions('42', s);
		expect(recoveryResume.consume('42', 3)).toBeNull();
	});

	it("forgetting every episode forgets a recovery's pending point too", () => {
		const s = memory();
		recoveryResume.capture('42', 3, 700);
		clearAllPositions(s);
		expect(recoveryResume.consume('42', 3)).toBeNull();
	});

	it('forgets every kept episode', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1420, s);
		savePosition('7', 1, 100, 1420, s);
		clearAllPositions(s);
		expect(readPosition('42', 3, s)).toBeNull();
		expect(readPosition('7', 1, s)).toBeNull();
	});

	it('keeps only the most recent episodes', () => {
		const s = memory();
		for (let ep = 1; ep <= MAX_POSITIONS + 5; ep++) savePosition('42', ep, 100, 1420, s);
		expect(readPosition('42', 1, s)).toBeNull();
		expect(readPosition('42', MAX_POSITIONS + 5, s)).toBe(100);
		expect(readPosition('42', 6, s)).toBe(100);
	});

	it('a storage that refuses or holds garbage reads as nothing and never throws', () => {
		const refusing: PositionStorage = {
			getItem: () => {
				throw new Error('denied');
			},
			setItem: () => {
				throw new Error('denied');
			}
		};
		expect(() => savePosition('42', 3, 612.4, 1420, refusing)).not.toThrow();
		expect(readPosition('42', 3, refusing)).toBeNull();
		const garbage = memory();
		garbage.setItem('ani-gui.watch-positions', '{not json');
		expect(readPosition('42', 3, garbage)).toBeNull();
		savePosition('42', 3, 612.4, 1420, garbage);
		expect(readPosition('42', 3, garbage)).toBe(612.4);
	});

	describe('the default store', () => {
		const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
		afterEach(() => {
			if (original) Object.defineProperty(globalThis, 'localStorage', original);
			else Reflect.deleteProperty(globalThis, 'localStorage');
		});

		it("is the renderer's local storage", () => {
			const s = memory();
			Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: s });
			savePosition('42', 3, 612.4, 1420);
			expect(readPosition('42', 3)).toBe(612.4);
			expect(readPosition('42', 3, s)).toBe(612.4);
			clearPosition('42', 3);
			expect(readPosition('42', 3, s)).toBeNull();
		});

		it('a storage the renderer refuses to hand over reads as nothing', () => {
			Object.defineProperty(globalThis, 'localStorage', {
				configurable: true,
				get: () => {
					throw new Error('denied');
				}
			});
			expect(() => savePosition('42', 3, 612.4, 1420)).not.toThrow();
			expect(readPosition('42', 3)).toBeNull();
		});
	});
});

// A session a Continue card opened writes its positions for the card's
// history row, by the row's provider show id. The card's match can be a
// guess the next load corrects, and the positions keyed by the guess
// are then on no show the card names; removing the card still reaches
// them through the row.
describe('positions written for a Continue row', () => {
	it("forgets the row's positions, and keeps a detail-page play's and another row's", () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		markStarted('A', 4, s, 'row-x');
		savePosition('A', 5, 600, 1420, s);
		savePosition('B', 1, 600, 1420, s, 'row-y');

		clearRowPositions(['row-x'], s);

		expect(readPosition('A', 3, s)).toBeNull();
		expect(readPosition('A', 4, s)).toBeNull();
		expect(readPosition('A', 5, s)).toBe(600);
		expect(readPosition('B', 1, s)).toBe(600);
	});

	it("is the latest write's: a detail-page play of the episode is no longer the row's", () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		savePosition('A', 3, 700, 1420, s);
		savePosition('A', 4, 600, 1420, s, 'row-x');
		savePosition('A', 4, 700, 1420, s, 'row-y');

		clearRowPositions(['row-x'], s);

		expect(readPosition('A', 3, s)).toBe(700);
		expect(readPosition('A', 4, s)).toBe(700);
	});

	it('keeps a position whose show a remaining card is', () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		savePosition('B', 3, 600, 1420, s, 'row-x');

		clearRowPositions(['row-x'], s, new Set(['A']));

		expect(readPosition('A', 3, s)).toBe(600);
		expect(readPosition('B', 3, s)).toBeNull();
	});

	it('stays with the position as newer episodes push older ones out', () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		for (let ep = 1; ep < MAX_POSITIONS; ep++) savePosition('C', ep, 600, 1420, s);

		clearRowPositions(['row-x'], s);

		expect(readPosition('A', 3, s)).toBeNull();
		expect(readPosition('C', 1, s)).toBe(600);
	});

	it('leaves positions kept before rows were recorded as they were', () => {
		const s = memory();
		s.setItem('ani-gui.watch-positions', JSON.stringify([['A:3', 600]]));

		clearRowPositions(['row-x'], s);

		expect(readPosition('A', 3, s)).toBe(600);
	});

	it("drops a pending recovery point for a forgotten position's show", () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		recoveryResume.capture('A', 3, 700);

		clearRowPositions(['row-x'], s);

		expect(recoveryResume.consume('A', 3)).toBeNull();
	});
});

// A Continue delete's cleanup can wait on Kitsu, and the user can open
// the removed show and play it meanwhile. The cleanup takes what was
// kept when the rows were gone, never a point made since.
describe("a removal's cleanup, as of when its rows were gone", () => {
	it("forgets the show's points kept before, and keeps those written since", () => {
		const s = memory();
		s.setItem('ani-gui.watch-positions', JSON.stringify([['A:1', 300]]));
		savePosition('A', 2, 600, 1420, s);
		savePosition('A', 3, 600, 1420, s);
		const since = snapshotPositions();
		savePosition('A', 3, 700, 1420, s);
		markStarted('A', 4, s);

		clearShowPositions('A', s, since);

		expect(readPosition('A', 1, s), 'kept by an earlier session').toBeNull();
		expect(readPosition('A', 2, s)).toBeNull();
		expect(readPosition('A', 3, s), 'rewritten since').toBe(700);
		expect(readPosition('A', 4, s), 'started since').toBe(0);
	});

	it("forgets the rows' points kept before, and keeps those written since", () => {
		const s = memory();
		savePosition('A', 2, 600, 1420, s, 'row-x');
		savePosition('A', 3, 600, 1420, s, 'row-x');
		const since = snapshotPositions();
		savePosition('A', 3, 700, 1420, s, 'row-x');
		savePosition('A', 4, 700, 1420, s, 'row-x');

		clearRowPositions(['row-x'], s, new Set(), since);

		expect(readPosition('A', 2, s)).toBeNull();
		expect(readPosition('A', 3, s)).toBe(700);
		expect(readPosition('A', 4, s)).toBe(700);
	});

	it('keeps a recovery point captured since, and drops one captured before', () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s, 'row-x');
		recoveryResume.capture('B', 1, 500);
		const since = snapshotPositions();
		recoveryResume.capture('A', 3, 700);

		clearShowPositions('A', s, since);
		clearRowPositions(['row-x'], s, new Set(), since);

		expect(recoveryResume.consume('A', 3)).toBe(700);

		savePosition('B', 1, 600, 1420, s, 'row-y');
		recoveryResume.capture('B', 1, 500);
		const later = snapshotPositions();
		clearShowPositions('B', s, later);
		expect(recoveryResume.consume('B', 1)).toBeNull();
	});
});

describe("a removal's cleanup and a pick or write since", () => {
	it('restarts a point kept before when its episode was picked again since', () => {
		// The removal forgets what was kept then, the old point with it;
		// the pick is new, so the episode stays started, at zero.
		const s = memory();
		savePosition('A', 3, 600, 1420, s);
		savePosition('A', 4, 600, 1420, s, 'row-x');
		const since = snapshotPositions();
		markStarted('A', 3, s);
		markStarted('A', 4, s);

		clearShowPositions('A', s, since);
		clearRowPositions(['row-x'], s, new Set(), since);

		expect(readPosition('A', 3, s)).toBe(0);
		expect(readPosition('A', 4, s)).toBe(0);
	});

	it('leaves a picked point alone when no removal is under way', () => {
		const s = memory();
		savePosition('A', 3, 600, 1420, s);
		markStarted('A', 3, s);

		expect(readPosition('A', 3, s)).toBe(600);
	});

	it('forgets a point whose rewrite since the storage refused', () => {
		const s = memory();
		let refuse = false;
		const flaky: PositionStorage = {
			getItem: (k) => s.getItem(k),
			setItem: (k, v) => {
				if (refuse) throw new Error('quota');
				s.setItem(k, v);
			}
		};
		savePosition('A', 3, 600, 1420, flaky);
		const since = snapshotPositions();
		refuse = true;
		savePosition('A', 3, 700, 1420, flaky);
		refuse = false;

		clearShowPositions('A', flaky, since);

		expect(readPosition('A', 3, flaky)).toBeNull();
	});
});

describe('a point kept in a file that holds the next episode too', () => {
	const HOLDS = { last: 2, split: 1440 };

	it('is read back with what the file held, and keeps a row beside it', () => {
		const s = memory();
		savePosition('7', 1, 1740, 2868, s, 'row-1', HOLDS);
		expect(readKept('7', 1, s)).toEqual({ seconds: 1740, holds: HOLDS });
		expect(readPosition('7', 1, s)).toBe(1740);
		clearRowPositions(['row-1'], s);
		expect(readKept('7', 1, s)).toBeNull();
	});

	it('loses what the file held once a file of the episode alone keeps a point', () => {
		const s = memory();
		savePosition('7', 1, 1740, 2868, s, null, HOLDS);
		savePosition('7', 1, 600, 1440, s);
		expect(readKept('7', 1, s)).toEqual({ seconds: 600 });
	});

	it('moves with its point to another number', () => {
		const s = memory();
		savePosition('7', 1, 1740, 2868, s, null, HOLDS);
		movePosition('7', 1, 3, s);
		expect(readKept('7', 3, s)).toEqual({ seconds: 1740, holds: HOLDS });
	});

	it('moves as it is, what its file held included', () => {
		// A move is the same episode under another number, or the play
		// answering another episode: a place in the later episode is
		// kept under it beside the file's point ($lib/play/opened-inside).
		const s = memory();
		savePosition('7', 1, 1740, 2868, s, null, HOLDS);
		movePosition('7', 1, 2, s);
		expect(readKept('7', 2, s)).toEqual({ seconds: 1740, holds: HOLDS });
	});

	it('reads a stored point whose file note is not one as the point alone', () => {
		const s = memory();
		s.setItem('ani-gui.watch-positions', JSON.stringify([['7:1', 900, null, { last: 'x' }]]));
		expect(readKept('7', 1, s)).toEqual({ seconds: 900 });
	});
});

describe('movePosition', () => {
	it('keeps what was kept for one number under another', () => {
		const s = memory();
		savePosition('42', 24.5, 612, 1420, s, 'row-1');
		movePosition('42', 24.5, 12.5, s);
		expect(readPosition('42', 12.5, s)).toBe(612);
		expect(readPosition('42', 24.5, s)).toBeNull();
	});

	it('keeps the point already under the number it moves to, and forgets the other', () => {
		// The episode was watched under its number now since: that is
		// the later point.
		const s = memory();
		savePosition('42', 24.5, 612, 1420, s);
		savePosition('42', 12.5, 100, 1420, s);
		movePosition('42', 24.5, 12.5, s);
		expect(readPosition('42', 12.5, s)).toBe(100);
		expect(readPosition('42', 24.5, s)).toBeNull();
	});

	it('moves nothing of another show, and nothing when there is nothing to move', () => {
		const s = memory();
		savePosition('7', 24.5, 612, 1420, s);
		movePosition('42', 24.5, 12.5, s);
		expect(readPosition('7', 24.5, s)).toBe(612);
		expect(readPosition('42', 12.5, s)).toBeNull();
	});
});

describe('movePosition (what it answers)', () => {
	it('answers whether a point now sits under the number it moved to', () => {
		const s = memory();
		expect(movePosition('42', 24.5, 12.5, s)).toBe(false);
		savePosition('42', 24.5, 612, 1420, s);
		expect(movePosition('42', 24.5, 12.5, s)).toBe(true);
		savePosition('42', 24.5, 300, 1420, s);
		expect(movePosition('42', 24.5, 12.5, s)).toBe(false);
		expect(readPosition('42', 12.5, s)).toBe(612);
	});

	it('answers no when the storage refuses the move, and the point stays where it was', () => {
		const s = memory();
		let refuse = false;
		const flaky: PositionStorage = {
			getItem: (k) => s.getItem(k),
			setItem: (k, v) => {
				if (refuse) throw new Error('quota');
				s.setItem(k, v);
			}
		};
		savePosition('42', 24.5, 612, 1420, flaky);
		refuse = true;
		expect(movePosition('42', 24.5, 12.5, flaky)).toBe(false);
		refuse = false;
		expect(readPosition('42', 24.5, flaky)).toBe(612);
		expect(readPosition('42', 12.5, flaky)).toBeNull();
	});
});

describe('the episodes of a show with a kept position', () => {
	it("lists each of the show's episodes Continue would take as left part-way", () => {
		const s = memory();
		savePosition('8063', 6, 600, 1420, s);
		markStarted('8063', 7, s);
		savePosition('8063', 7.5, 300, 1420, s);
		savePosition('80630', 2, 600, 1420, s);
		savePosition('7158', 6, 600, 1420, s);
		expect(keptEpisodes('8063', s).sort((a, b) => a - b)).toEqual([6, 7, 7.5]);
		for (const ep of keptEpisodes('8063', s)) expect(readPosition('8063', ep, s)).not.toBeNull();
		expect(keptEpisodes('none', s)).toEqual([]);
		expect(keptEpisodes('8063', null)).toEqual([]);
	});
});

describe('whether an episode was left part-way', () => {
	it('is whether a position is kept for it, a started mark at zero included', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1400, s);
		markStarted('42', 4, s);
		expect(leftPartWay('42', 3, s)).toBe(true);
		expect(leftPartWay('42', 4, s)).toBe(true);
		expect(leftPartWay('42', 5, s)).toBe(false);
		expect(leftPartWay('43', 3, s)).toBe(false);
	});

	it('is not, once the episode was left in its last minutes', () => {
		const s = memory();
		savePosition('42', 3, 612.4, 1400, s);
		savePosition('42', 3, 1390, 1400, s);
		expect(leftPartWay('42', 3, s)).toBe(false);
	});
});
