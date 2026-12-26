import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { AiringStatus } from '$lib/api';
import { downloadTop } from './download-top';

const first = (n: number) =>
	Array.from({ length: n }, (_, i) => ({ number: i + 1, relative_number: null }));
const listing = (...ns: number[]) => ns.map((number) => ({ number, relative_number: null }));
const aired = (n: number) => ({ aired: n }) as AiringStatus;

const nothing = {
	playable: null,
	rows: null,
	announced: null,
	cap: null,
	airing: null,
	playing: null,
	inOther: false,
	sourcesOn: false,
	listOut: false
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

	it('lets what has aired lower the total and the list, never raise them', () => {
		// An airing schedule can be a longer entry's: no count says the
		// show has the episodes past Kitsu's.
		const longer = { ...nothing, rows: first(12), announced: 12, cap: 12, airing: aired(13) };
		expect(downloadTop(longer)).toBe(12);
		const outrun = { ...nothing, announced: 5, cap: 5 };
		expect(downloadTop({ ...outrun, rows: first(8), airing: aired(10) })).toBe(8);
		expect(downloadTop({ ...outrun, airing: aired(10) })).toBe(5);
		expect(downloadTop({ ...outrun, airing: aired(4) })).toBe(4);
		expect(downloadTop({ ...longer, airing: aired(8) })).toBe(8);
	});

	it.each([false, true])(
		'offers a short season no further than Kitsu counts it, whose schedule says more aired (switch on: %s)',
		(sourcesOn) => {
			// A 12-episode season on a longer entry's airing schedule.
			const short = { ...nothing, rows: first(12), announced: 12, cap: 12, sourcesOn };
			expect(downloadTop({ ...short, airing: aired(24) })).toBe(12);
			expect(downloadTop({ ...short, airing: aired(24), playing: 3 })).toBe(12);
			expect(downloadTop({ ...short, rows: null, airing: aired(24) })).toBe(12);
		}
	);

	it("goes by the sources' count for a season that ran long, and by Kitsu's with none", () => {
		const longer = { ...nothing, rows: first(12), announced: 12, cap: 13, airing: aired(13) };
		expect(downloadTop({ ...longer, playable: 13, sourcesOn: true })).toBe(13);
		expect(downloadTop({ ...longer, sourcesOn: true })).toBe(12);
		expect(downloadTop(longer)).toBe(12);
	});

	it("holds the source's count to Kitsu's with the switch off", () => {
		const longer = { ...nothing, rows: first(12), announced: 12, cap: 13, airing: aired(13) };
		expect(downloadTop({ ...longer, playable: 13 })).toBe(12);
		expect(downloadTop({ ...longer, playable: 10 })).toBe(10);
		expect(downloadTop({ ...nothing, rows: first(8), cap: 8, playable: 24 })).toBe(8);
		// But for the episode playing in the audio downloaded, which the
		// source has.
		expect(downloadTop({ ...longer, playable: 13, playing: 13 })).toBe(13);
		expect(downloadTop({ ...longer, playable: 13, playing: 13, inOther: true })).toBe(12);
	});

	it("raises the sources' count to the episode playing, no further than that count", () => {
		const checked = { ...nothing, playable: 13, airing: aired(12), sourcesOn: true };
		expect(downloadTop({ ...checked, playing: 13 })).toBe(13);
		expect(downloadTop({ ...checked, playing: 15 })).toBe(13);
		expect(downloadTop({ ...checked, playing: 13, inOther: true })).toBe(12);
		expect(downloadTop({ ...checked, playing: 3 })).toBe(12);
	});

	it("offers nothing on what has aired alone while Kitsu's list is still being read", () => {
		const reading = { ...nothing, airing: aired(10), listOut: true };
		expect(downloadTop(reading)).toBeNull();
		expect(downloadTop({ ...reading, playing: 3 })).toBeNull();
		expect(downloadTop({ ...reading, listOut: false })).toBe(10);
		// A count that does not rest on what has aired alone stands.
		expect(downloadTop({ ...reading, announced: 5, cap: 5 })).toBe(5);
		expect(downloadTop({ ...reading, playable: 7 })).toBe(7);
		expect(downloadTop({ ...reading, playable: 7, sourcesOn: true })).toBe(7);
	});

	it('counts nothing for a list that holds no episodes', () => {
		expect(downloadTop({ ...nothing, rows: [] })).toBeNull();
		expect(downloadTop(nothing)).toBeNull();
	});

	it('goes by a whole list that stops short of what has aired', () => {
		expect(downloadTop({ ...nothing, rows: first(8), airing: aired(10) })).toBe(8);
		expect(downloadTop({ ...nothing, rows: first(8), airing: aired(6) })).toBe(6);
	});

	it('goes no lower than a list that may go on, for a total it has outrun', () => {
		const outrun = { ...nothing, announced: 5, cap: 5 };
		expect(downloadTop({ ...outrun, rows: first(15) })).toBe(15);
		expect(downloadTop({ ...outrun, rows: first(20) })).toBe(20);
		expect(downloadTop({ ...outrun, rows: first(20), airing: aired(13) })).toBe(13);
	});

	it('goes by the total for a list that numbers its episodes on from an earlier season', () => {
		const later = first(12).map((row) => ({ ...row, number: row.number + 12 }));
		expect(downloadTop({ ...nothing, rows: later, announced: 12, cap: 12 })).toBe(12);
	});

	it('goes by no stray number past the episodes listed', () => {
		const stray = [...first(12), { number: 99, relative_number: null }];
		expect(downloadTop({ ...nothing, rows: stray, announced: 12, cap: 12 })).toBe(12);
		expect(downloadTop({ ...nothing, rows: stray, announced: 5, cap: 5 })).toBe(12);
	});

	it('refuses no episode listed after one the list leaves out', () => {
		const five = { ...nothing, announced: 5, cap: 5 };
		expect(downloadTop({ ...five, rows: listing(1, 2, 3, 5, 6, 7, 8) })).toBe(8);
		expect(downloadTop({ ...five, rows: listing(1, 6, 7, 8) })).toBe(8);
		expect(downloadTop({ ...nothing, rows: listing(1, 2, 3, 5, 6, 7, 8, 9) })).toBe(9);
	});

	it('refuses no episode of a whole list that leaves out the first, with no total', () => {
		const top = (...ns: number[]) => downloadTop({ ...nothing, rows: listing(...ns) });
		expect(top(2, 3, 4, 5, 6, 7, 8)).toBe(8);
		expect(top(8)).toBe(8);
		// No total says these number on from an earlier season: they are
		// the show's episodes, as the page draws and plays them.
		expect(top(8, 9, 10, 11, 12)).toBe(12);
		// As far as what a page holds back, too.
		expect(downloadTop({ ...nothing, rows: listing(2, 3), cap: 6 })).toBe(6);
	});

	it('takes no list for whole that leaves one out and goes on past a page', () => {
		const gap = first(20).filter((row) => row.number !== 2);
		expect(downloadTop({ ...nothing, rows: gap })).toBeNull();
		expect(downloadTop({ ...nothing, rows: listing(1, 2, 3, 13) })).toBeNull();
		expect(downloadTop({ ...nothing, rows: gap, announced: 5, cap: 5 })).toBe(20);
		// A number no list reaches is a stray one.
		expect(downloadTop({ ...nothing, rows: listing(1, 2, 3, 99) })).toBe(3);
	});

	it('goes no lower than the episode playing, once anything counts the show', () => {
		expect(downloadTop({ ...nothing, announced: 5, cap: 5, playing: 10 })).toBe(10);
		expect(downloadTop({ ...nothing, rows: first(8), announced: 5, cap: 5, playing: 10 })).toBe(10);
		expect(downloadTop({ ...nothing, announced: 24, airing: aired(8), playing: 10 })).toBe(10);
		// But for a source's count, which is what it has in this audio.
		expect(downloadTop({ ...nothing, playable: 12, playing: 15 })).toBe(12);
	});

	it('takes no list for whole that stops short of the episode playing', () => {
		expect(downloadTop({ ...nothing, rows: first(8), playing: 10 })).toBeNull();
		expect(downloadTop({ ...nothing, rows: first(8), announced: 24, playing: 10 })).toBe(24);
		expect(downloadTop({ ...nothing, rows: first(8), playing: 8 })).toBe(8);
		// A recap after the last episode is within the list.
		expect(downloadTop({ ...nothing, rows: first(8), playing: 8.5 })).toBe(8);
	});

	it('goes no further for an episode playing in the other audio', () => {
		const other = { ...nothing, playing: 15, inOther: true };
		expect(downloadTop({ ...other, rows: first(12), announced: 12, cap: 12 })).toBe(12);
		expect(downloadTop({ ...other, airing: aired(13) })).toBe(13);
		// But the show has it, and a list that stops short is not whole.
		expect(downloadTop({ ...other, rows: first(8) })).toBeNull();
	});

	const count = fc.option(fc.integer({ min: 1, max: 40 }), { nil: null });
	const known = fc.record({
		playable: count,
		rows: fc.option(fc.integer({ min: 0, max: 20 }).map(first), { nil: null }),
		announced: count,
		cap: count,
		playing: count,
		inOther: fc.constant(false),
		sourcesOn: fc.boolean(),
		listOut: fc.constant(false)
	});

	it('goes by what has aired where nothing else counts the show, or by what the sources play of it', () => {
		fc.assert(
			fc.property(known, fc.integer({ min: 0, max: 40 }), (k, n) => {
				const uncounted = { ...k, rows: null, announced: null, airing: aired(n) };
				// The episode playing is out, whatever the schedule says.
				const out = Math.max(n, k.playing ?? 0);
				expect(downloadTop({ ...uncounted, playable: null })).toBe(out);
				if (k.playable === null) return;
				const checked = { ...k, airing: aired(n), sourcesOn: true, playing: null };
				expect(downloadTop(checked)).toBe(Math.min(n, k.playable));
			})
		);
	});

	it('goes by a list alone only where that reaches the episode playing', () => {
		fc.assert(
			fc.property(known, count, (k, n) => {
				const airing = n === null ? null : aired(n);
				const top = downloadTop({ ...k, playable: null, announced: null, airing });
				expect(top === null || top >= (k.playing ?? 0)).toBe(true);
			})
		);
	});

	it('offers no fewer as the list grows, for an announced total', () => {
		fc.assert(
			fc.property(
				known,
				count,
				fc.integer({ min: 1, max: 40 }),
				// The step past which a list may go on, among the others.
				fc.oneof(fc.nat(19), fc.constant(11)),
				(k, n, announced, listed) => {
					const show = { ...k, announced, airing: n === null ? null : aired(n) };
					const before = downloadTop({ ...show, rows: first(listed) });
					const after = downloadTop({ ...show, rows: first(listed + 1) });
					expect(after!).toBeGreaterThanOrEqual(before!);
				}
			)
		);
	});

	it('refuses no episode of a list that starts at the first', () => {
		fc.assert(
			fc.property(fc.uniqueArray(fc.integer({ min: 2, max: 20 })), count, (others, announced) => {
				const rows = listing(1, ...others);
				const top = downloadTop({ ...nothing, rows, announced, cap: announced });
				// With no total, only a list known to be whole counts.
				expect(top === null || top >= Math.max(1, ...others)).toBe(true);
				if (announced !== null) expect(top).not.toBeNull();
			})
		);
	});

	it('refuses no episode of any list no total is announced for', () => {
		fc.assert(
			fc.property(fc.uniqueArray(fc.integer({ min: 1, max: 20 })), (listed) => {
				const top = downloadTop({ ...nothing, rows: listing(...listed) });
				expect(top === null || top === Math.max(...listed)).toBe(true);
			})
		);
	});

	it('never refuses the episode playing for what is announced, listed or aired', () => {
		fc.assert(
			fc.property(known, count, fc.integer({ min: 1, max: 40 }), (k, n, playing) => {
				const airing = n === null ? null : aired(n);
				const top = downloadTop({ ...k, playable: null, airing, playing });
				expect(top === null || top >= playing).toBe(true);
			})
		);
	});

	it('offers no more for an episode playing in the other audio', () => {
		fc.assert(
			fc.property(known, count, fc.integer({ min: 1, max: 40 }), (k, n, playing) => {
				const airing = n === null ? null : aired(n);
				const none = downloadTop({ ...k, airing, playing: null });
				// A list that stops short of it says nothing of the show's
				// count: the show has the episode, in some audio.
				const unlisted = downloadTop({ ...k, rows: null, announced: null, airing, playing: null });
				const top = downloadTop({ ...k, airing, playing, inOther: true });
				expect([null, none, unlisted]).toContain(top);
			})
		);
	});

	it('offers no more than the counts and what has aired allow', () => {
		fc.assert(
			fc.property(known, count, (k, n) => {
				const show = { ...k, playing: null, airing: n === null ? null : aired(n) };
				const top = downloadTop(show);
				if (top === null) return;
				// What Kitsu's total and list count, by themselves.
				const kitsu = downloadTop({ ...show, playable: null, airing: null });
				if (n !== null) expect(top).toBeLessThanOrEqual(n);
				if (show.playable !== null) expect(top).toBeLessThanOrEqual(show.playable);
				// With the switch on, the sources' count is evidence of
				// episodes past Kitsu's.
				const sourcesCount = show.sourcesOn && show.playable !== null;
				if (kitsu !== null && !sourcesCount) expect(top).toBeLessThanOrEqual(kitsu);
			})
		);
	});

	it("goes no further for the episode playing than a source's count", () => {
		fc.assert(
			fc.property(known, count, (k, n) => {
				if (k.playable === null) return;
				const top = downloadTop({ ...k, airing: n === null ? null : aired(n) });
				expect(top).not.toBeNull();
				expect(top!).toBeLessThanOrEqual(k.playable);
			})
		);
	});

	it('withholds, while the list is read, only a count that rests on what has aired alone', () => {
		fc.assert(
			fc.property(known, count, (k, n) => {
				const show = { ...k, airing: n === null ? null : aired(n) };
				const reading = downloadTop({ ...show, listOut: true });
				const read = downloadTop(show);
				if (reading !== null) expect(reading).toBe(read);
				else if (read !== null) expect(downloadTop({ ...show, airing: null })).toBeNull();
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

	it("goes by the sources' count alone where their check gave one", () => {
		fc.assert(
			fc.property(known, fc.integer({ min: 0, max: 40 }), (k, playable) => {
				expect(downloadTop({ ...k, playable, airing: null, sourcesOn: true })).toBe(playable);
			})
		);
	});
});
