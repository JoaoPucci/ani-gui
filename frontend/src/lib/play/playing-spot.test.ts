import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { cardPress, playingSpot, previousInFile } from './playing-spot';
import type { ServedFile } from './file-place';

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

describe('cardPress', () => {
	const at = (point: number, served: ServedFile = JOINED) => ({
		episode: 1,
		served,
		spot: playingSpot({ episode: 1, served, point, held: null })
	});

	it('does nothing for the episode playing, on either side of the split', () => {
		expect(cardPress(1, at(100))).toEqual({ kind: 'playing' });
		expect(cardPress(2, at(1500))).toEqual({ kind: 'playing' });
	});

	it('seeks within the file to where the other episode it holds begins', () => {
		expect(cardPress(2, at(100))).toEqual({ kind: 'seek', to: 1440 });
		expect(cardPress(1, at(1500))).toEqual({ kind: 'seek', to: 0 });
	});

	it('plays any other episode', () => {
		expect(cardPress(3, at(100))).toEqual({ kind: 'play' });
		expect(cardPress(3, at(1500))).toEqual({ kind: 'play' });
	});

	it("plays the next episode where the file is not known to hold it, and does nothing for the file's own", () => {
		for (const served of [
			{ covers: 2, split: null },
			{ covers: null, split: null }
		]) {
			expect(cardPress(1, at(2000, served))).toEqual({ kind: 'playing' });
			expect(cardPress(2, at(2000, served))).toEqual({ kind: 'play' });
		}
	});

	it('does nothing for the card the spot names, seeks for the other one the file holds, and plays the rest', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				fc.integer({ min: 1, max: 210 }),
				(episode, more, split, point, n) => {
					const served = { covers: episode + more, split };
					const spot = playingSpot({ episode, served, point, held: null });
					const press = cardPress(n, { episode, served, spot });
					if (n === spot.episode) expect(press).toEqual({ kind: 'playing' });
					else if (n === episode) expect(press).toEqual({ kind: 'seek', to: 0 });
					else if (n === episode + more) expect(press).toEqual({ kind: 'seek', to: split });
					else expect(press).toEqual({ kind: 'play' });
				}
			)
		);
	});
});

describe('previousInFile', () => {
	const spotAt = (point: number, served: ServedFile = JOINED) =>
		playingSpot({ episode: 1, served, point, held: null });

	it("goes back to the file's own episode from the later one it holds", () => {
		expect(previousInFile({ episode: 1, spot: spotAt(1500) })).toBe(1);
	});

	it("is none in the file's own episode, and where nothing later is known", () => {
		expect(previousInFile({ episode: 1, spot: spotAt(100) })).toBeNull();
		expect(
			previousInFile({ episode: 1, spot: spotAt(1500, { covers: 2, split: null }) })
		).toBeNull();
	});

	it("is the file's episode exactly where the spot is past the split", () => {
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
					expect(previousInFile({ episode, spot })).toBe(point >= split ? episode : null);
				}
			)
		);
	});
});
