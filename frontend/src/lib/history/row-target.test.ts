import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { resumeCap } from '$lib/detail/episode-caps';
import { episodeAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fakeStep } from '../../test/steps-fake';
import { continueAsk } from './continue-ask';
import { pageOf, pickEpisode, rowTarget } from './row-target';

// The episode a Continue card offers and the Kitsu pages it reads.

/** The target of a card whose row recorded `epNo`, as Home's row-ready
 *  reaches it: the backend's answer (its fake, offer/steps.rs) for the
 *  row at the card's cap (`resumeCap`), and the pages for that. */
function cardTarget(
	epNo: string,
	match: KitsuAnimeRef,
	playable: number | null,
	opts: {
		airing: AiringStatus | null;
		leftPartWay?: (kitsuId: string, episode: number) => boolean;
	}
) {
	const counted = playable ?? match.episode_count ?? null;
	const cap = resumeCap(playable, match.episode_count ?? null, opts.airing);
	const ask = continueAsk({ ep_no: epNo }, match.id, cap, opts.leftPartWay);
	return rowTarget(match.id, fakeStep(ask).resume.episode, { counted, cap });
}

const show = (episodeCount: number | null): KitsuAnimeRef =>
	kitsuRefAnswer({
		id: 'k1',
		slug: 'k1',
		canonical_title: 'Show',
		titles: {},
		episode_count: episodeCount,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});

const aired = (n: number): AiringStatus => ({
	aired: n,
	next_episode: n + 1,
	next_airing_at: null,
	upcoming: []
});

describe('pageOf', () => {
	it('is the page of twenty holding the episode, page 1 for anything below 1', () => {
		expect([pageOf(1), pageOf(20), pageOf(21), pageOf(40), pageOf(0), pageOf(-3)]).toEqual([
			1, 1, 2, 2, 1, 1
		]);
	});
});

describe('rowTarget', () => {
	it('reads the page after a card the aired count stops below its raised count, and none for one it does not stop', () => {
		// Raised past a gap or held episodes to 24, stopped at 20 aired.
		expect(rowTarget('k1', 20, { counted: 24, cap: 20 }).floorPage).toBe(2);
		// Nothing aired stops it: the count is the cap.
		expect(rowTarget('k1', 20, { counted: 20, cap: 20 }).floorPage).toBeNull();
	});

	it('goes on to the next episode, on its page, keyed by show, page and episode, read against its count', () => {
		expect(cardTarget('5', show(12), null, { airing: null })).toEqual({
			nextEpisode: 6,
			kitsuPage: 1,
			floorPage: null,
			listCap: 12,
			target: 'k1|1|6'
		});
	});

	it('keys its read by show, page and episode alone: a count that comes or changes reads nothing again', () => {
		expect(rowTarget('k1', 6, { counted: null, cap: null }).target).toBe('k1|1|6');
		expect(rowTarget('k1', 6, { counted: 12, cap: 12, listCap: 24 })).toMatchObject({
			listCap: 24,
			target: 'k1|1|6'
		});
	});

	it('stops at the aired count', () => {
		expect(cardTarget('5', show(12), null, { airing: aired(5) }).nextEpisode).toBe(5);
	});

	it('reads the page after the aired count when the card stops at the end of a page', () => {
		expect(cardTarget('20', show(24), null, { airing: aired(20) })).toMatchObject({
			nextEpisode: 20,
			kitsuPage: 1,
			floorPage: 2
		});
	});

	it('reads the page after an episode it replays past a cap the aired count clamped', () => {
		// Watched 20, a stale schedule says 1 aired: the card replays 20,
		// and whether 21 is out is on page 2.
		expect(cardTarget('20', show(24), null, { airing: aired(1) })).toMatchObject({
			nextEpisode: 20,
			floorPage: 2
		});
	});

	it('reads no other page when the card stops mid-page, or is not stopped by the aired count', () => {
		expect(cardTarget('5', show(24), null, { airing: aired(5) }).floorPage).toBeNull();
		expect(cardTarget('3', show(24), null, { airing: aired(20) }).floorPage).toBeNull();
		// Below the aired count at the end of a page: nothing it stops.
		expect(cardTarget('19', show(30), null, { airing: aired(24) }).floorPage).toBeNull();
		// At the end of the show, not of what aired: nothing after to date.
		expect(cardTarget('20', show(20), null, { airing: null }).floorPage).toBeNull();
	});

	it("goes by the source's count before the anime database's", () => {
		expect(cardTarget('5', show(12), 5, { airing: null }).nextEpisode).toBe(5);
	});

	it('reopens an episode left part-way', () => {
		const target = cardTarget('5', show(12), null, {
			airing: null,
			leftPartWay: (id, ep) => id === 'k1' && ep === 5
		});
		expect(target.nextEpisode).toBe(5);
	});

	it('never goes on past what aired, and reads a floor page exactly for a card the aired count stops at the end of its page', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 0, max: 200 }),
				(watched, count, out) => {
					const t = cardTarget(String(watched), show(count), null, { airing: aired(out) });
					// Past what aired only to replay what was already watched.
					if (out > 0) expect(t.nextEpisode).toBeLessThanOrEqual(Math.max(out, watched));
					expect(t.kitsuPage).toBe(pageOf(t.nextEpisode));
					expect(t.target).toBe(`k1|${t.kitsuPage}|${t.nextEpisode}`);
					if (t.floorPage !== null) expect(t.floorPage).toBe(t.kitsuPage + 1);
					// A floor page exactly for a card the aired count stops — at
					// it or replaying past it — at the end of its page.
					const cap = Math.min(count, out);
					const stopped = cap !== count && t.nextEpisode >= cap;
					expect(t.floorPage !== null).toBe(stopped && t.nextEpisode % 20 === 0);
				}
			)
		);
	});

	it('reads the next page for a card the aired count stops at the end of its page, at it or replaying past it', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 9 }),
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 200 }),
				(page, outSeed, countSeed) => {
					const watched = page * 20;
					// Aired up to the card's episode, fewer than the show counts.
					const out = 1 + (outSeed % watched);
					const count = out + 1 + (countSeed % 50);
					const t = cardTarget(String(watched), show(count), null, { airing: aired(out) });
					expect(t.nextEpisode).toBe(watched);
					expect(t.floorPage).toBe(page + 1);
				}
			)
		);
	});

	it('reads no next page for a card below the aired count at the end of its page', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 9 }),
				fc.integer({ min: 1, max: 100 }),
				fc.integer({ min: 1, max: 50 }),
				(page, outPast, countPast) => {
					// Watched the one before a page end, more aired, more still to come.
					const watched = page * 20 - 1;
					const out = page * 20 + outPast;
					const count = out + countPast;
					const t = cardTarget(String(watched), show(count), null, { airing: aired(out) });
					expect(t.nextEpisode).toBe(page * 20);
					expect(t.floorPage).toBeNull();
				}
			)
		);
	});
});

describe('pickEpisode', () => {
	const ep = (id: string, number: number | null, relative: number | null) =>
		episodeAnswer({ id, number, relative_number: relative, thumbnail: null });

	it('takes the episode by its number before one by its number in its season', () => {
		const eps = [ep('season-2-ep-1', 13, 1), ep('ep-1', 1, 1)];
		expect(pickEpisode(eps, 1)?.id).toBe('ep-1');
		expect(pickEpisode([ep('season-2-ep-1', 13, 1)], 1)?.id).toBe('season-2-ep-1');
		expect(pickEpisode([ep('ep-2', 2, 2)], 1)).toBeNull();
	});

	it('answers an episode the page has under that number, or null (property)', () => {
		const anEp = fc.record({
			number: fc.option(fc.integer({ min: 1, max: 30 })),
			relative: fc.option(fc.integer({ min: 1, max: 30 }))
		});
		fc.assert(
			fc.property(fc.array(anEp, { maxLength: 8 }), fc.integer({ min: 1, max: 30 }), (rows, n) => {
				const eps = rows.map((r, i) => ep(`e${i}`, r.number, r.relative));
				const picked = pickEpisode(eps, n);
				const byNumber = eps.some((e) => e.number === n);
				const bySeason = eps.some((e) => e.relative_number === n);
				if (!byNumber && !bySeason) return picked === null;
				if (byNumber) return picked?.number === n;
				return picked?.relative_number === n;
			})
		);
	});
});
