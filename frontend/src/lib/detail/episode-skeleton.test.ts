import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { UNKNOWN_COUNT_TILES, fallbackEpisodeNumbers, skeletonTiles } from './episode-skeleton';

describe("the episode list's placeholder", () => {
	it('draws a whole page of tiles for a show with more episodes than a page', () => {
		expect(skeletonTiles(24, 1, 12)).toBe(12);
		expect(skeletonTiles(1100, 3, 12)).toBe(12);
	});

	it('draws one tile for each episode of a show shorter than a page', () => {
		expect(skeletonTiles(12, 1, 12)).toBe(12);
		expect(skeletonTiles(3, 1, 12)).toBe(3);
	});

	it("draws the last page's remainder", () => {
		expect(skeletonTiles(26, 3, 12)).toBe(2);
	});

	it('draws a fixed handful while the count is not known', () => {
		expect(skeletonTiles(null, 1, 12)).toBe(UNKNOWN_COUNT_TILES);
		expect(skeletonTiles(0, 1, 12)).toBe(UNKNOWN_COUNT_TILES);
	});

	it('draws a tile past the last page, never none', () => {
		expect(skeletonTiles(12, 2, 12)).toBe(1);
	});

	it("draws, page by page, as many tiles as the show's episodes", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 3000 }),
				fc.integer({ min: 1, max: 50 }),
				(count, size) => {
					const pages = Math.ceil(count / size);
					let drawn = 0;
					for (let page = 1; page <= pages; page++) {
						const tiles = skeletonTiles(count, page, size);
						expect(tiles).toBeGreaterThanOrEqual(1);
						expect(tiles).toBeLessThanOrEqual(size);
						drawn += tiles;
					}
					expect(drawn).toBe(count);
				}
			)
		);
	});
});

describe('fallbackEpisodeNumbers', () => {
	it("numbers a page's tiles from the page's first episode", () => {
		expect(fallbackEpisodeNumbers(null, 1, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
		expect(fallbackEpisodeNumbers(null, 2, 12)).toEqual([
			13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24
		]);
	});

	it('stops at the count when one is known', () => {
		expect(fallbackEpisodeNumbers(30, 3, 12)).toEqual([25, 26, 27, 28, 29, 30]);
		expect(fallbackEpisodeNumbers(5, 1, 12)).toEqual([1, 2, 3, 4, 5]);
	});

	it('takes a count of 0 as no count, as the placeholder does', () => {
		expect(fallbackEpisodeNumbers(0, 1, 12)).toEqual(fallbackEpisodeNumbers(null, 1, 12));
		expect(fallbackEpisodeNumbers(0, 2, 12)).toEqual(fallbackEpisodeNumbers(null, 2, 12));
	});

	it('draws nothing for a page whose episode numbers are past the safe integers', () => {
		// ?page=1000000000000000 with no count known: the episodes would be
		// near 1.2e16, where n + 1 === n and counting to the page's end
		// never finishes.
		expect(fallbackEpisodeNumbers(null, 1e15, 12)).toEqual([]);
		expect(fallbackEpisodeNumbers(0, 1e15, 12)).toEqual([]);
		expect(fallbackEpisodeNumbers(null, 1e300, 12)).toEqual([]);
	});

	it('draws nothing for a page past the count', () => {
		expect(fallbackEpisodeNumbers(30, 4, 12)).toEqual([]);
	});

	it('every number is on the page and within the count, in order', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 30 }),
				(count, page, pageSize) => {
					const got = fallbackEpisodeNumbers(count, page, pageSize);
					const first = (page - 1) * pageSize + 1;
					return (
						got.length <= pageSize && got.every((n, i) => n === first + i && (!count || n <= count))
					);
				}
			)
		);
	});

	it('never draws more than a page, and only safe integers, for any page', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 0, max: 500 }), { nil: null }),
				fc.oneof(
					fc.integer({ min: 1, max: 60 }),
					fc.double({ min: 1, max: 1e300, noNaN: true }).map(Math.floor)
				),
				fc.integer({ min: 1, max: 30 }),
				(count, page, pageSize) => {
					const got = fallbackEpisodeNumbers(count, page, pageSize);
					return got.length <= pageSize && got.every((n) => Number.isSafeInteger(n));
				}
			)
		);
	});

	it('draws a full page while the count reaches past it', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 1, max: 500 }), { nil: null }),
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 30 }),
				(count, page, pageSize) => {
					fc.pre(count === null || count >= page * pageSize);
					return fallbackEpisodeNumbers(count, page, pageSize).length === pageSize;
				}
			)
		);
	});
});
