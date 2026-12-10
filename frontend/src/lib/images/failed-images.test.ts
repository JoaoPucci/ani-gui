import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { failedHeroImages, recordHeroImageFailure } from '$lib/hero/framing';
import {
	beginImageVisit,
	failedImages,
	firstUnfailed,
	noteImageFailed,
	noteImageNavigation,
	recordImageFailure
} from './failed-images';

const COVER = 'https://media.kitsu.app/anime/20/cover_image/large.jpg';
const POSTER = 'https://media.kitsu.app/anime/20/poster_image/medium.jpg';

beforeEach(() => failedImages.clear());

describe('firstUnfailed', () => {
	it('is the first address held', () => {
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
		expect(firstUnfailed([null, POSTER])).toBe(POSTER);
		expect(firstUnfailed([undefined, '', POSTER])).toBe(POSTER);
	});
	// An empty address is no image. The chain of `??` this replaced
	// stopped on one and drew the frame's plain state with a size
	// still unasked.
	it('passes over an empty address, as one that is not set, for the next', () => {
		expect(firstUnfailed(['', POSTER])).toBe(POSTER);
		expect(firstUnfailed(['', COVER, POSTER])).toBe(COVER);
		expect(firstUnfailed([''])).toBeNull();
		expect(firstUnfailed(['', null, undefined, ''])).toBeNull();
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
	it('reads the record it is handed in place of the visit’s', () => {
		noteImageFailed(COVER);
		expect(firstUnfailed([COVER, POSTER], new Set())).toBe(COVER);
		expect(firstUnfailed([COVER, POSTER], new Set([COVER, POSTER]))).toBeNull();
	});
	it('for any addresses and any failures, is the first held address that has not failed', () => {
		const address = fc.constantFrom('a', 'b', 'c', 'd', 'e');
		const held = fc.oneof(address, fc.constant(''), fc.constant(null), fc.constant(undefined));
		fc.assert(
			fc.property(fc.array(held, { maxLength: 8 }), fc.uniqueArray(address), (urls, failures) => {
				const failed = new Set(failures);
				const picked = firstUnfailed(urls, failed);
				const expected = urls.find((u) => !!u && !failed.has(u)) ?? null;
				expect(picked).toBe(expected);
			})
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

describe('a navigation', () => {
	const at = (path: string) => new URL(`http://127.0.0.1:1420${path}`);

	it('to another page begins a visit', () => {
		noteImageFailed(COVER);
		noteImageNavigation(at('/anime/20'), at('/search?q=bebop'));
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
	});
	it('from a show to its franchise, or to another show, begins a visit', () => {
		noteImageFailed(COVER);
		noteImageNavigation(at('/anime/20'), at('/anime/20/franchise'));
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
		noteImageFailed(COVER);
		noteImageNavigation(at('/anime/20'), at('/anime/21'));
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
	});
	it('that opens the app’s first page begins a visit', () => {
		noteImageFailed(COVER);
		noteImageNavigation(null, at('/'));
		expect(firstUnfailed([COVER, POSTER])).toBe(COVER);
	});
	// The page stays on screen with its frames drawn: asking again
	// would swap a drawn fallback for an image known to have failed.
	it('that keeps the page, changing its query or its fragment alone, keeps the record', () => {
		noteImageFailed(COVER);
		noteImageNavigation(at('/anime/20'), at('/anime/20?page=2'));
		noteImageNavigation(at('/anime/20?page=2'), at('/anime/20?page=2&ep=14'));
		noteImageNavigation(at('/play/20?ep=1'), at('/play/20?ep=2#x'));
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
	});
	it('for any two addresses, keeps the record exactly when the page is the same', () => {
		const path = fc.constantFrom('/', '/search', '/anime/20', '/anime/20/franchise', '/play/20');
		const query = fc.constantFrom('', '?page=2', '?q=a', '?ep=3#t');
		fc.assert(
			fc.property(path, query, path, query, (fromPath, fromQuery, toPath, toQuery) => {
				failedImages.clear();
				noteImageFailed(COVER);
				noteImageNavigation(at(fromPath + fromQuery), at(toPath + toQuery));
				expect(failedImages.has(COVER)).toBe(fromPath === toPath);
			})
		);
	});
});

describe('the record the frames share', () => {
	it('is the one the hero bands keep', () => {
		expect(failedHeroImages).toBe(failedImages);
		const band = new EventTarget();
		recordHeroImageFailure(band as unknown as HTMLImageElement, COVER);
		band.dispatchEvent(new Event('error'));
		expect(firstUnfailed([COVER, POSTER])).toBe(POSTER);
		noteImageFailed(POSTER);
		expect(failedHeroImages.has(POSTER)).toBe(true);
	});
});

describe('recordImageFailure', () => {
	const fail = (img: EventTarget) => img.dispatchEvent(new Event('error'));
	const asImage = (img: EventTarget) => img as unknown as HTMLImageElement;

	it('records the address an image was drawn from when it fails', () => {
		const img = new EventTarget();
		recordImageFailure(asImage(img), POSTER);
		fail(img);
		expect([...failedImages]).toEqual([POSTER]);
	});

	// The failure of an image already taken down belongs to the visit it
	// was drawn in, which may have ended: it is not the next one's.
	it('records nothing for an image that fails after it was taken down', () => {
		const img = new EventTarget();
		recordImageFailure(asImage(img), POSTER).destroy();
		beginImageVisit();
		fail(img);
		expect([...failedImages]).toEqual([]);
	});
});
