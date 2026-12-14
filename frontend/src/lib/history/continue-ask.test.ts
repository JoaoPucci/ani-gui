// What a Continue card asks the backend about where its click goes: the
// row's episode as the history reads it, the cap the card draws with,
// and whether that episode was left part-way. The answer is the
// backend's (offer/steps.rs).

import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { continueAsk, continueAsks, drawnMatch } from './continue-ask';

const row = (id: string, ep_no: string): HistoryEntry => ({ id, ep_no, title: id });
const show = (id: string, episode_count: number | null) => ({ id, episode_count }) as KitsuAnimeRef;

describe('continueAsk', () => {
	it("asks with the row's episode, the cap and whether it was left part-way", () => {
		const partWay = vi.fn((kitsuId: string, episode: number) => kitsuId === 'k' && episode === 5);
		expect(continueAsk(row('r', '5'), 'k', 12, partWay)).toEqual({
			cap: 12,
			last_watched: 5,
			left_part_way: true,
			kitsu_id: 'k'
		});
		expect(partWay).toHaveBeenCalledWith('k', 5);
	});

	it('reads the row as the history does: a recap stays a recap, a range by its first', () => {
		expect(continueAsk(row('r', '7.5'), 'k', null).last_watched).toBe(7.5);
		expect(continueAsk(row('r', '1-12'), 'k', null).last_watched).toBe(1);
	});

	it('asks about a row with no episode as one with no history, asking nothing of part-way', () => {
		const partWay = vi.fn(() => true);
		expect(continueAsk(row('r', 'abc'), 'k', 12, partWay)).toEqual({
			cap: 12,
			last_watched: null,
			left_part_way: false,
			kitsu_id: 'k'
		});
		expect(partWay).not.toHaveBeenCalled();
	});

	it('asks nothing was left part-way when nothing says so', () => {
		expect(continueAsk(row('r', '5'), 'k', 12).left_part_way).toBe(false);
	});

	it('names the audio the show plays in, when it is known', () => {
		const modeOf = (kitsuId: string) => (kitsuId === 'k' ? 'dub' : null);
		expect(continueAsk(row('r', '5'), 'k', 12, undefined, modeOf).mode).toBe('dub');
		expect(continueAsk(row('r', '5'), 'other', 12, undefined, modeOf)).not.toHaveProperty('mode');
	});

	it('names the copy the show plays, as its play names it, and none when none is chosen', () => {
		const versionOf = (kitsuId: string) => (kitsuId === 'k' ? 'uncensored' : undefined);
		expect(continueAsk(row('r', '5'), 'k', 12, undefined, undefined, versionOf).version).toBe(
			'uncensored'
		);
		expect(
			continueAsk(row('r', '5'), 'other', 12, undefined, undefined, versionOf)
		).not.toHaveProperty('version');
	});
});

describe('continueAsks', () => {
	it("asks for each matched card, at its playable count else its show's count", () => {
		const rows = [row('a', '5'), row('b', '3'), row('c', '1')];
		const matches = { a: show('ka', 24), b: show('kb', 12), c: null };
		expect(
			continueAsks(
				rows,
				matches,
				{ a: 12 },
				() => false,
				() => 'sub'
			)
		).toEqual({
			a: { cap: 12, last_watched: 5, left_part_way: false, kitsu_id: 'ka', mode: 'sub' },
			b: { cap: 12, last_watched: 3, left_part_way: false, kitsu_id: 'kb', mode: 'sub' }
		});
	});

	it("names each card's copy, as its play names it", () => {
		const rows = [row('a', '5'), row('b', '3')];
		const matches = { a: show('ka', 24), b: show('kb', 12) };
		const asks = continueAsks(
			rows,
			matches,
			{},
			() => false,
			undefined,
			(id) => (id === 'ka' ? 'uncensored' : undefined)
		);
		expect(asks.a.version).toBe('uncensored');
		expect(asks.b).not.toHaveProperty('version');
	});

	it('asks with no cap when neither count is known', () => {
		expect(continueAsks([row('a', '5')], { a: show('ka', null) }, {}, () => false)).toEqual({
			a: { cap: null, last_watched: 5, left_part_way: false, kitsu_id: 'ka' }
		});
	});
});

describe('drawnMatch', () => {
	// A card draws as it did before its match landed until the backend
	// answers where it goes: no episode is offered yet, and a look
	// remembered from an earlier visit is neither drawn over nor
	// forgotten for it.
	it('draws a card awaiting its answer as one whose match is not in', () => {
		const match = show('k', 12);
		expect(drawnMatch(match, true)).toBeUndefined();
	});

	it('draws a card with its match once answered, or with none', () => {
		const match = show('k', 12);
		expect(drawnMatch(match, false)).toBe(match);
		expect(drawnMatch(null, false)).toBeNull();
		expect(drawnMatch(undefined, false)).toBeUndefined();
	});
});
