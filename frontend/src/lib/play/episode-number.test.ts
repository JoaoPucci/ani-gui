import { describe, expect, it } from 'vitest';
import {
	extraOnPage,
	parseEpisodeNumber,
	parseHistoryEpisode,
	stripColumns,
	wholeEpisodeCount
} from './episode-number';
import { fakeStep } from '../../test/steps-fake';

describe('parseEpisodeNumber', () => {
	it('reads no episode past the safe integers', () => {
		// The player pages its strip from the URL's episode: an episode
		// near 1e300 names Kitsu pages where counting never ends.
		expect(parseEpisodeNumber('9007199254740993')).toBeNull();
		expect(parseEpisodeNumber('1e300')).toBeNull();
		expect(parseEpisodeNumber(String(Number.MAX_SAFE_INTEGER))).toBe(Number.MAX_SAFE_INTEGER);
	});

	it('keeps a fractional extra as the number it is', () => {
		// Play URLs carry `episode=7.5` for a recap; read as a whole
		// number it became episode 7, and everything keyed by it with it.
		expect(parseEpisodeNumber('7.5')).toBe(7.5);
		expect(parseEpisodeNumber(' 12.5 ')).toBe(12.5);
		expect(parseEpisodeNumber('0.5')).toBe(0.5);
	});

	it('reads a whole episode as before', () => {
		expect(parseEpisodeNumber('7')).toBe(7);
		expect(parseEpisodeNumber('1')).toBe(1);
	});

	it('has no episode for anything else', () => {
		for (const raw of [null, undefined, '', '  ', 'abc', '0', '-3', 'NaN', 'Infinity', '7abc']) {
			expect(parseEpisodeNumber(raw), String(raw)).toBeNull();
		}
	});
});

// The steps either side are the backend's (offer/steps.rs), answered
// by its fake.
const previousEpisode = (playing: number) => fakeStep({ playing }).around!.previous.episode;
const nextEpisode = (playing: number) => fakeStep({ playing }).around!.next.episode;

describe('the steps either side of an episode', () => {
	it('step a whole episode by one', () => {
		expect(previousEpisode(7)).toBe(6);
		expect(nextEpisode(7)).toBe(8);
	});

	it('step from a fractional extra to the whole episodes either side', () => {
		// The recap 7.5 sits between episodes 7 and 8; there is no 6.5
		// or 8.5 to go to.
		expect(previousEpisode(7.5)).toBe(7);
		expect(nextEpisode(7.5)).toBe(8);
		expect(previousEpisode(0.5)).toBe(0);
		expect(nextEpisode(0.5)).toBe(1);
	});
});

describe('extraOnPage', () => {
	it('places a recap on the page of the whole episode it follows', () => {
		// Pages of five: 1–5, 6–10. 5.5 follows 5, so page 1; 10.5
		// follows 10, so page 2.
		expect(extraOnPage(5.5, 1, 5)).toBe(true);
		expect(extraOnPage(5.5, 2, 5)).toBe(false);
		expect(extraOnPage(7.5, 2, 5)).toBe(true);
		expect(extraOnPage(10.5, 2, 5)).toBe(true);
		expect(extraOnPage(10.5, 3, 5)).toBe(false);
	});

	it('places a recap before episode 1 on page 1', () => {
		expect(extraOnPage(0.5, 1, 5)).toBe(true);
		expect(extraOnPage(0.5, 2, 5)).toBe(false);
	});
});

describe('parseHistoryEpisode', () => {
	it("reads the vectors the backend's `history_episode` is held to (offer/resume_test.rs)", () => {
		const vectors: [string, number | null][] = [
			['6', 6],
			['7.5', 7.5],
			['1-12', 1],
			['', null],
			['0', null],
			['x', null],
			['.5', null],
			['7.5.3', 7.5],
			['  12 extra', 12],
			['6.', 6],
			['\u{feff}7', 7],
			['\u{a0}\u{3000}7', 7],
			['\u{85}7', null]
		];
		for (const [raw, want] of vectors) expect(parseHistoryEpisode(raw)).toBe(want);
	});

	it('reads a history row by the episode it starts with', () => {
		expect(parseHistoryEpisode('7.5')).toBe(7.5);
		expect(parseHistoryEpisode('7')).toBe(7);
		expect(parseHistoryEpisode('1-12')).toBe(1);
		expect(parseHistoryEpisode(' 3 ')).toBe(3);
	});

	it('has no episode for a row that names none', () => {
		for (const raw of [null, undefined, '', 'abc', '0', '-1', '0-3']) {
			expect(parseHistoryEpisode(raw), String(raw)).toBeNull();
		}
	});
});

describe('wholeEpisodeCount', () => {
	it('counts the whole episodes on a page, not the extras beside them', () => {
		const tiles = [0.5, 1, 2, 3, 4, 5, 5.5].map((number) => ({ number, relative_number: null }));
		expect(wholeEpisodeCount(tiles)).toBe(5);
	});

	it('reads relative_number where number is missing', () => {
		expect(
			wholeEpisodeCount([
				{ number: null, relative_number: 3 },
				{ number: null, relative_number: null }
			])
		).toBe(1);
	});
});

describe('stripColumns', () => {
	it('gives every tile on a page its own column, recaps included', () => {
		// The play strip is one row: a page of 1–5 with 0.5 and 5.5 beside
		// it holds seven tiles, and a sixth column would otherwise wrap.
		expect(stripColumns(7, 5)).toBe(7);
		expect(stripColumns(6, 5)).toBe(6);
	});

	it('keeps a page’s width when it holds fewer tiles', () => {
		expect(stripColumns(5, 5)).toBe(5);
		expect(stripColumns(2, 5)).toBe(5);
	});
});
