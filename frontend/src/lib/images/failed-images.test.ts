import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { failedHeroImages, noteHeroImageFailed } from '$lib/hero/framing';
import { beginImageVisit, failedImages, firstUnfailed, noteImageFailed } from './failed-images';

const COVER = 'https://media.kitsu.app/anime/20/cover_image/large.jpg';
const POSTER = 'https://media.kitsu.app/anime/20/poster_image/medium.jpg';

beforeEach(() => failedImages.clear());

describe('firstUnfailed', () => {
	it('is the first address held', () => {
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
		expect(firstUnfailed([null, POSTER])).toBe(POSTER);
		expect(firstUnfailed([undefined, '', POSTER])).toBe(POSTER);
	});
	it('passes over an address that failed, for the next', () => {
		noteImageFailed(COVER);
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
	});
	it('is null, the plain state, when nothing is held or everything failed', () => {
		expect(firstUnfailed([])).toBeNull();
		expect(firstUnfailed([null, undefined])).toBeNull();
		noteImageFailed(COVER);
		noteImageFailed(POSTER);
		expect(firstUnfailed([COVER, POSTER])).toBeNull();
	});
	it('reads the record it is handed in place of the session’s', () => {
		noteImageFailed(COVER);
		expect(firstUnfailed([COVER, POSTER], new Set())).toBe(COVER);
		expect(firstUnfailed([COVER, POSTER], new Set([COVER, POSTER]))).toBeNull();
	});
	it('for any addresses and any failures, is the first held address that has not failed', () => {
		const address = fc.constantFrom('a', 'b', 'c', 'd', 'e');
		fc.assert(
			fc.property(
				fc.array(fc.option(address, { nil: null }), { maxLength: 8 }),
				fc.uniqueArray(address),
				(urls, failures) => {
					const failed = new Set(failures);
					const picked = firstUnfailed(urls, failed);
					const expected = urls.find((u) => u !== null && !failed.has(u)) ?? null;
					expect(picked).toBe(expected);
				}
			)
		);
	});
});

describe('a visit’s record', () => {
	it('holds a failure for as long as the visit lasts', () => {
		noteImageFailed(COVER);
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
	});
	it('is empty when the next visit begins, so every address is asked for again', () => {
		noteImageFailed(COVER);
		noteImageFailed(POSTER);
		expect(firstUnfailed([COVER, POSTER])).toBeNull();
		beginImageVisit();
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
		expect(failedHeroImages.size).toBe(0);
	});
	it('for any failures, a new visit asks for the first address held', () => {
		const address = fc.constantFrom('a', 'b', 'c', 'd', 'e');
		fc.assert(
			fc.property(
				fc.array(fc.option(address, { nil: null }), { maxLength: 8 }),
				fc.uniqueArray(address),
				(urls, failures) => {
					failedImages.clear();
					for (const f of failures) noteImageFailed(f);
					beginImageVisit();
					expect(firstUnfailed(urls)).toBe(urls.find((u) => u !== null) ?? null);
				}
			)
		);
	});
});

describe('the record the frames share', () => {
	it('is the one the hero bands keep', () => {
		expect(failedHeroImages).toBe(failedImages);
		noteHeroImageFailed(COVER);
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
		noteImageFailed(POSTER);
		expect(failedHeroImages.has(POSTER)).toBe(true);
	});
});
