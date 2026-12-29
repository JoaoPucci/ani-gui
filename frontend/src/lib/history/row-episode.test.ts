import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import { episodeAnswer } from '$lib/testing/wire-answers';
import { numberedOn } from '$lib/detail/listed-reach';
import { createEpisodeReads, pickOnPage, type EpisodeReadDeps } from './row-episode';
import { rowTarget } from './row-target';
import { noRowForWantOfCount } from './row-pick';
import { byNumberWithoutCount } from '$lib/detail/listed-reach';

// The episode a Continue card names among a page of Kitsu's list, read
// against the count its page is read against.

/** Kitsu's rows `a` to `b`, numbered within their season from `a - on`. */
const rows = (a: number, b: number, on: number): KitsuEpisode[] =>
	Array.from({ length: b - a + 1 }, (_, i) =>
		episodeAnswer({ id: `ep-${a + i}`, number: a + i, relative_number: a + i - on })
	);

describe('pickOnPage', () => {
	it("names Kitsu's row of the number on a list from 1, and the season's own on one numbered on", () => {
		expect(pickOnPage(rows(1, 13, 0), 13, 1, 13)?.id).toBe('ep-13');
		// 13 to 25 for 13: Kitsu's 13 is the season's first, its 25 the
		// thirteenth.
		expect(pickOnPage(rows(13, 25, 12), 13, 1, 13)?.id).toBe('ep-25');
		// With no count, nothing tells whether it is numbered on: Kitsu's
		// 13 could be the season's first, so no row is named.
		expect(pickOnPage(rows(13, 25, 12), 13, 1, null)).toBeNull();
		// A list that starts on 1 is read by number whatever its count.
		expect(pickOnPage(rows(1, 13, 0), 13, 1, null)?.id).toBe('ep-13');
		// Kitsu's second page of a list from 1 starts on 21.
		expect(pickOnPage(rows(21, 30, 0), 23, 2, null)?.id).toBe('ep-23');
	});

	it('names, with no count, only the row every count would name (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 0, max: 30 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 80 }),
				(from, length, on, page, n) => {
					const eps = rows(from, from + length - 1, on);
					const picked = pickOnPage(eps, n, page, null);
					if (picked === null) return;
					for (let cap = 1; cap <= 100; cap++)
						expect(pickOnPage(eps, n, page, cap)?.id).toBe(picked.id);
				}
			)
		);
	});

	it("names a row of a page read as numbered on only by its season's number (property)", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 2, max: 60 }),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 80 }),
				(from, length, on, cap, n) => {
					const eps = rows(from, from + length - 1, on);
					const read = new Map([[1, eps]]);
					const picked = pickOnPage(eps, n, 1, cap);
					if (numberedOn({ read, cap })) {
						expect(picked === null || picked.relative_number === n).toBe(true);
					} else if (n >= from && n < from + length) {
						expect(picked?.number).toBe(n);
					}
				}
			)
		);
	});
});

describe('noRowForWantOfCount', () => {
	it('holds exactly for no row picked with no count on a page that may be numbered on (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 60 }),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 0, max: 30 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 80 }),
				fc.option(fc.integer({ min: 1, max: 80 }), { nil: null }),
				(from, length, on, page, n, cap) => {
					const eps = rows(from, from + length - 1, on);
					const ep = pickOnPage(eps, n, page, cap);
					const noRow = noRowForWantOfCount(ep, cap, page, eps);
					expect(noRow).toBe(ep === null && cap === null && !byNumberWithoutCount(page, eps));
					// Named a row, or read with a count, it is never so.
					if (ep !== null || cap !== null) expect(noRow).toBe(false);
				}
			)
		);
	});
});

describe('createEpisodeReads, on a page that may be numbered on and with no count', () => {
	const match = { id: 'k' } as KitsuAnimeRef;
	const flush = () => new Promise((r) => setTimeout(r, 0));

	/** A card's reads of a page holding Kitsu's `a` to `b`, the wait for
	 *  its count ended by `endWait`. */
	function reads(a: number, b: number, on: number) {
		let endWait!: () => void;
		const wait = new Promise<void>((r) => (endWait = r));
		const named: { id: string | null; forEpisode: number }[] = [];
		const held: [string, boolean][] = [];
		const deps = {
			fetchKitsuEpisodes: async () => rows(a, b, on),
			setEpisode: (_entry: string, ep: KitsuEpisode | null, forEpisode: number) =>
				named.push({ id: ep?.id ?? null, forEpisode }),
			countWait: () => wait,
			holding: (entry: string, on: boolean) => held.push([entry, on])
		};
		const r = createEpisodeReads(deps as EpisodeReadDeps);
		return { r, named, held, endWait: () => endWait() };
	}
	const at13 = rowTarget('k', 13, { counted: null, cap: null });

	it('names nothing until the count comes, then the row the count names', async () => {
		const { r, named, held } = reads(13, 25, 12);
		r.place('e', match, at13);
		await flush();
		expect(named).toEqual([]);
		expect(held).toEqual([['e', true]]);
		expect(r.current('e')).toBe(at13.target);
		r.hear('e', 'k', 13);
		expect(named).toEqual([{ id: 'ep-25', forEpisode: 13 }]);
		expect(held).toEqual([
			['e', true],
			['e', false]
		]);
	});

	it('names no row once the wait ends with no count', async () => {
		const { r, named, endWait } = reads(13, 25, 12);
		r.place('e', match, at13);
		await flush();
		endWait();
		await flush();
		expect(named).toEqual([{ id: null, forEpisode: 13 }]);
		// Drawn, a count after it names nothing.
		r.hear('e', 'k', 13);
		expect(named).toEqual([{ id: null, forEpisode: 13 }]);
	});

	it('names its row at once on a list that starts on 1', async () => {
		const { r, named, held } = reads(1, 13, 0);
		r.place('e', match, at13);
		await flush();
		expect(named).toEqual([{ id: 'ep-13', forEpisode: 13 }]);
		expect(held).toEqual([]);
	});

	it('reads the held page no more for the same episode, and lets it go for another', async () => {
		const { r, named, held } = reads(13, 30, 12);
		r.place('e', match, at13);
		await flush();
		r.place('e', match, at13);
		await flush();
		expect(named).toEqual([]);
		r.place('e', match, rowTarget('k', 14, { counted: null, cap: null }));
		expect(held).toEqual([
			['e', true],
			['e', false]
		]);
		r.hear('e', 'k', 13);
		await flush();
		// The held page named nothing; the new read names the season's
		// fourteenth, Kitsu's 26, by the count heard while it was out.
		expect(named).toEqual([{ id: 'ep-26', forEpisode: 14 }]);
	});

	it('names its episode with a still refilled while it waits for the count', async () => {
		let refill: ((eps: KitsuEpisode[]) => void) | undefined;
		const named: (KitsuEpisode | null)[] = [];
		const deps = {
			fetchKitsuEpisodes: async (
				_kitsuId: string,
				_page: number,
				opts?: { onRefill?: (eps: KitsuEpisode[]) => void }
			) => {
				refill = opts?.onRefill;
				return rows(13, 25, 12);
			},
			setEpisode: (_entry: string, ep: KitsuEpisode | null) => named.push(ep),
			countWait: () => new Promise<void>(() => {})
		};
		const r = createEpisodeReads(deps as EpisodeReadDeps);
		r.place('e', match, at13);
		await flush();
		expect(named).toEqual([]);
		// AniList's still for each row lands while the card waits.
		refill?.(
			rows(13, 25, 12).map((ep) => ({ ...ep, thumbnail: { original: `https://still/${ep.id}` } }))
		);
		r.hear('e', 'k', 13);
		expect(named.map((ep) => [ep?.id, ep?.thumbnail?.original])).toEqual([
			['ep-25', 'https://still/ep-25']
		]);
	});

	it('names nothing for a hold another episode replaced, when its wait ends', async () => {
		const { r, named, endWait } = reads(13, 25, 12);
		r.place('e', match, at13);
		await flush();
		r.place('e', match, rowTarget('k', 14, { counted: null, cap: null }));
		await flush();
		endWait();
		await flush();
		// Only the read for 14, also held, is named: with no row.
		expect(named).toEqual([{ id: null, forEpisode: 14 }]);
	});

	it('names nothing for a card linked to another show while it waited', async () => {
		const { r, named, held, endWait } = reads(13, 25, 12);
		r.place('e', match, at13);
		await flush();
		r.leave('e', 'other');
		expect(held).toEqual([
			['e', true],
			['e', false]
		]);
		endWait();
		await flush();
		expect(named).toEqual([]);
	});

	it('is not let go by a count of another show', async () => {
		const { r, named, held } = reads(13, 25, 12);
		r.place('e', match, at13);
		await flush();
		r.hear('e', 'other', 13);
		expect(named).toEqual([]);
		expect(held).toEqual([['e', true]]);
	});

	it('says whether it named no row for want of a count', async () => {
		const said: [string, boolean][] = [];
		const make = (a: number, b: number, on: number, wait: Promise<void>) =>
			createEpisodeReads({
				fetchKitsuEpisodes: async () => rows(a, b, on),
				setEpisode: () => {},
				countWait: () => wait,
				noRowForWantOfCount: (entry: string, noRow: boolean) => said.push([entry, noRow])
			} as EpisodeReadDeps);
		// Its wait over with no count: no row, for want of one.
		const ended = make(13, 25, 12, Promise.resolve());
		ended.place('a', match, at13);
		await flush();
		await flush();
		// Its count came: the row it names.
		const counted = make(13, 25, 12, new Promise(() => {}));
		counted.place('b', match, at13);
		await flush();
		counted.hear('b', 'k', 13);
		// A page from 1, read by its numbers.
		const fromOne = make(1, 13, 0, new Promise(() => {}));
		fromOne.place('c', match, at13);
		await flush();
		expect(said).toEqual([
			['a', true],
			['b', false],
			['c', false]
		]);
	});
});
