import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { AiringStatus } from '$lib/api';
import { downloadTop } from './download-top';

const first = (n: number) =>
	Array.from({ length: n }, (_, i) => ({ number: i + 1, relative_number: null }));
const aired = (n: number) => ({ aired: n }) as AiringStatus;

describe('downloadTop', () => {
	it("goes by Kitsu's whole list where no check counted the show", () => {
		expect(downloadTop({ playable: null, rows: first(8), cap: null, airing: null })).toBe(8);
		// 5 announced, 8 listed.
		expect(downloadTop({ playable: null, rows: first(8), cap: 5, airing: null })).toBe(8);
	});

	it('leaves the announced total to the dialog where the list falls short of it', () => {
		expect(downloadTop({ playable: null, rows: first(12), cap: 24, airing: null })).toBeNull();
		expect(downloadTop({ playable: null, rows: first(8), cap: 24, airing: null })).toBeNull();
	});

	it('counts nothing for a list that holds no episodes, or was not read', () => {
		expect(downloadTop({ playable: null, rows: [], cap: null, airing: null })).toBeNull();
		expect(downloadTop({ playable: null, rows: null, cap: null, airing: null })).toBeNull();
	});

	const known = fc.record({
		playable: fc.option(fc.integer({ min: 1, max: 40 }), { nil: null }),
		rows: fc.option(fc.integer({ min: 0, max: 20 }).map(first), { nil: null }),
		cap: fc.option(fc.integer({ min: 1, max: 40 }), { nil: null })
	});

	it('offers no episode past what aired, nor past what a source plays', () => {
		fc.assert(
			fc.property(known, fc.integer({ min: 0, max: 40 }), (k, n) => {
				const top = downloadTop({ ...k, airing: aired(n) });
				expect(top).not.toBeNull();
				expect(top!).toBeLessThanOrEqual(Math.min(n, k.playable ?? n));
			})
		);
	});

	it("goes by the source's count alone where Kitsu's list was not read", () => {
		fc.assert(
			fc.property(known, (k) => {
				expect(downloadTop({ ...k, rows: null, airing: null })).toBe(k.playable);
			})
		);
	});
});
