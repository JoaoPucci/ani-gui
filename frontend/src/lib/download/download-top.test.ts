import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { AiringStatus } from '$lib/api';
import { downloadTop } from './download-top';

const first = (n: number) =>
	Array.from({ length: n }, (_, i) => ({ number: i + 1, relative_number: null }));
const aired = (n: number) => ({ aired: n }) as AiringStatus;

const nothing = {
	playable: null,
	rows: null,
	announced: null,
	cap: null,
	airing: null,
	playing: null
};

describe('downloadTop', () => {
	it("goes by Kitsu's whole list where no check counted the show", () => {
		expect(downloadTop({ ...nothing, rows: first(8) })).toBe(8);
		expect(downloadTop({ ...nothing, rows: first(8), announced: 5, cap: 5 })).toBe(8);
	});

	it('goes by the announced total where the list may go on, or was not read', () => {
		expect(downloadTop({ ...nothing, rows: first(12), announced: 24, cap: 24 })).toBe(24);
		expect(downloadTop({ ...nothing, rows: first(8), announced: 24, cap: 24 })).toBe(24);
		expect(downloadTop({ ...nothing, announced: 5, cap: 5 })).toBe(5);
	});

	it('goes by the announced total where the schedule names more aired', () => {
		// The schedule can be that of another entry of the show.
		expect(downloadTop({ ...nothing, announced: 5, cap: 5, airing: aired(9) })).toBe(5);
	});

	it('counts nothing for a list that holds no episodes', () => {
		expect(downloadTop({ ...nothing, rows: [] })).toBeNull();
		expect(downloadTop(nothing)).toBeNull();
	});

	it('takes no list for whole that stops short of what has aired', () => {
		expect(downloadTop({ ...nothing, rows: first(8), airing: aired(10) })).toBe(10);
		expect(downloadTop({ ...nothing, rows: first(8), airing: aired(6) })).toBe(6);
	});

	it('goes no lower than the list for an announced total it has outrun', () => {
		const outrun = { ...nothing, rows: first(8), announced: 5, cap: 5 };
		expect(downloadTop({ ...outrun, airing: aired(8) })).toBe(8);
		expect(downloadTop({ ...outrun, airing: aired(10) })).toBe(8);
		expect(downloadTop({ ...outrun, playing: 10 })).toBe(8);
	});

	it('takes no list for whole that stops short of the episode playing', () => {
		expect(downloadTop({ ...nothing, rows: first(8), playing: 10 })).toBeNull();
		expect(downloadTop({ ...nothing, rows: first(8), announced: 24, playing: 10 })).toBe(24);
		expect(downloadTop({ ...nothing, rows: first(8), playing: 8 })).toBe(8);
		// A recap after the last episode is within the list.
		expect(downloadTop({ ...nothing, rows: first(8), playing: 8.5 })).toBe(8);
	});

	const count = fc.option(fc.integer({ min: 1, max: 40 }), { nil: null });
	const known = fc.record({
		playable: count,
		rows: fc.option(fc.integer({ min: 0, max: 20 }).map(first), { nil: null }),
		announced: count,
		cap: count,
		playing: count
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

	it('goes by a list alone only where that reaches every episode known to exist', () => {
		fc.assert(
			fc.property(known, count, (k, n) => {
				const airing = n === null ? null : aired(n);
				const top = downloadTop({ ...k, playable: null, announced: null, airing });
				if (n === null) expect(top === null || top >= (k.playing ?? 0)).toBe(true);
				else expect(top).toBe(n);
			})
		);
	});

	it('offers no fewer for an episode more that has aired', () => {
		fc.assert(
			fc.property(known, fc.integer({ min: 0, max: 40 }), (k, n) => {
				const less = downloadTop({ ...k, airing: aired(n) });
				const more = downloadTop({ ...k, airing: aired(n + 1) });
				expect(more!).toBeGreaterThanOrEqual(less!);
			})
		);
	});

	it("goes by the source's count alone where a check gave one", () => {
		fc.assert(
			fc.property(known, fc.integer({ min: 0, max: 40 }), (k, playable) => {
				expect(downloadTop({ ...k, playable, airing: null })).toBe(playable);
			})
		);
	});
});
