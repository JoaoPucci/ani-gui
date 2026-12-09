import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { UNKNOWN_COUNT_TILES, skeletonTiles } from './episode-skeleton';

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
