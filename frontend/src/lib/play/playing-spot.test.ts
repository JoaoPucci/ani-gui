import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { playingSpot } from './playing-spot';

const JOINED = { covers: 2, split: 1440 };

describe('playingSpot', () => {
	it('names the episode the file was opened for before the split, and the later one past it', () => {
		expect(playingSpot({ episode: 1, served: JOINED, point: 1439, held: null })).toEqual({
			episode: 1,
			seconds: 1439
		});
		expect(playingSpot({ episode: 1, served: JOINED, point: 1440, held: null })).toEqual({
			episode: 2,
			seconds: 0
		});
		expect(playingSpot({ episode: 1, served: JOINED, point: 1500, held: null })).toEqual({
			episode: 2,
			seconds: 60
		});
	});

	it("stays on the file's episode when its split is not known, or it holds that episode alone", () => {
		for (const served of [
			{ covers: 2, split: null },
			{ covers: null, split: null },
			{ covers: 1, split: 1440 }
		]) {
			expect(playingSpot({ episode: 1, served, point: 2000, held: null })).toEqual({
				episode: 1,
				seconds: 2000
			});
		}
	});

	it('names the place the picker holds while it is open, wherever the point is', () => {
		const held = { episode: 2, seconds: 60 };
		expect(playingSpot({ episode: 1, served: JOINED, point: 10, held })).toEqual(held);
		expect(
			playingSpot({ episode: 1, served: { covers: null, split: null }, point: 10, held })
		).toBe(held);
	});

	it('is in the later episode exactly from the split on, and back in the first before it', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, more, split, point) => {
					const spot = playingSpot({
						episode,
						served: { covers: episode + more, split },
						point,
						held: null
					});
					if (point >= split) {
						expect(spot).toEqual({ episode: episode + more, seconds: point - split });
					} else {
						expect(spot).toEqual({ episode, seconds: point });
					}
				}
			)
		);
	});

	it("never moves off the file's episode where the file is not known to hold a later one", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
				fc.option(fc.integer({ min: 0, max: 3000 }), { nil: null }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, covers, split, point) => {
					fc.pre(covers === null || split === null || covers <= episode);
					expect(playingSpot({ episode, served: { covers, split }, point, held: null })).toEqual({
						episode,
						seconds: point
					});
				}
			)
		);
	});
});
