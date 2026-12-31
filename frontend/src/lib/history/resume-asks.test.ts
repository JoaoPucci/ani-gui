import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { AiringStatus, KitsuAnimeRef } from '$lib/api';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import {
	airingAsked,
	boundedClickCount,
	clickCap,
	clickCount,
	clickMode,
	letGo,
	ownAudioOf,
	playArgs,
	stepsCapOf
} from './resume-asks';

const audio = fc.constantFrom<'sub' | 'dub'>('sub', 'dub');

describe('clickMode', () => {
	it('plays in the audio the viewer took for the click, whatever the show and settings say', () => {
		fc.assert(
			fc.property(audio, audio, audio, (asked, show, settings) => {
				expect(clickMode(asked, () => show, 'k1', settings)).toBe(asked);
			})
		);
	});

	it("otherwise plays in the show's audio, else the settings'", () => {
		expect(
			clickMode(undefined, (_, fallback) => (fallback === 'sub' ? 'dub' : 'sub'), 'k1', 'sub')
		).toBe('dub');
		expect(clickMode(undefined, undefined, 'k1', 'dub')).toBe('dub');
	});

	it("hands the show's choice the show and the settings' audio", () => {
		const seen: unknown[] = [];
		clickMode(undefined, (id, fallback) => (seen.push(id, fallback), fallback), 'k9', 'dub');
		expect(seen).toEqual(['k9', 'dub']);
	});
});

describe('stepsCapOf', () => {
	it("asks with stepsCap's answer from the settled cap", () => {
		expect(stepsCapOf((id, cap) => (id === 'k1' && cap === 4 ? 12 : null), 'k1', 4)).toBe(12);
	});

	it('keeps the settled cap without one', () => {
		fc.assert(
			fc.property(fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }), (cap) => {
				expect(stepsCapOf(undefined, 'k1', cap)).toBe(cap);
			})
		);
	});
});

describe('clickCount', () => {
	const card = (count: number | null, approximate = false) => ({
		getPlayableCount: () => count,
		isPlayableCountApproximate: () => approximate
	});
	const found = async () => ({ count: 24, approximate: false });

	it("goes by the card's exact count, looking up nothing", async () => {
		const fetch = vi.fn(found);
		expect(await clickCount(card(12), 'r1', fetch)).toEqual({ count: 12, approximate: false });
		expect(fetch).not.toHaveBeenCalled();
	});

	it('looks one up when the card has none, or an approximate one', async () => {
		expect((await clickCount(card(null), 'r1', found)).count).toBe(24);
		expect((await clickCount(card(12, true), 'r1', found)).count).toBe(24);
	});

	it("goes by the card's count as it is after a lookup that failed", async () => {
		let count: number | null = null;
		const deps = { getPlayableCount: () => count };
		const failing = async () => {
			count = 13;
			throw new Error('down');
		};
		expect(await clickCount(deps, 'r1', failing)).toEqual({ count: 13, approximate: false });
	});
});

describe('boundedClickCount', () => {
	afterEach(() => {
		vi.useRealTimers();
	});

	it('gives a lookup still out at the check bound up: no count at all, and its request ended', async () => {
		vi.useFakeTimers();
		let signal: AbortSignal | undefined;
		const fetch = vi.fn((s: AbortSignal) => {
			signal = s;
			return new Promise<{ count: number | null; approximate: boolean }>(() => {});
		});
		let settled: unknown = 'pending';
		void boundedClickCount(
			{ getPlayableCount: () => 12, isPlayableCountApproximate: () => true },
			'r1',
			fetch
		).then((answer) => (settled = answer));
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
		// A moment before the bound the lookup still stands, its request open.
		expect(settled).toBe('pending');
		expect(signal?.aborted).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		expect(settled).toBeNull();
		expect(signal?.aborted).toBe(true);
		expect(fetch).toHaveBeenCalledOnce();
	});

	it("goes by the card's known count when the lookup fails within the bound", async () => {
		const answer = await boundedClickCount(
			{ getPlayableCount: () => 12, isPlayableCountApproximate: () => true },
			'r1',
			() => Promise.reject(new Error('down'))
		);
		// The card's count was approximate and nobody confirmed it: kept, still unconfirmed.
		expect(answer).toEqual({ count: 12, approximate: true });
	});

	it('goes by a count the card was given while the failed lookup was out', async () => {
		let count: number | null = null;
		const answer = await boundedClickCount({ getPlayableCount: () => count }, 'r1', async () => {
			count = 13;
			throw new Error('down');
		});
		expect(answer).toEqual({ count: 13, approximate: false });
	});

	it('goes by the answer a lookup gives within the bound, and ends nothing', async () => {
		let signal: AbortSignal | undefined;
		const answer = await boundedClickCount({ getPlayableCount: () => null }, 'r1', async (s) => {
			signal = s;
			return { count: 24, approximate: false };
		});
		expect(answer).toEqual({ count: 24, approximate: false });
		expect(signal?.aborted).toBe(false);
	});
});

describe('playArgs', () => {
	const play = {
		match: { id: '7' } as KitsuAnimeRef,
		title: 'T',
		episode: 2,
		mode: 'sub' as const
	};

	it("names a guess's row, and any other play's line", () => {
		expect(playArgs({ ...play, guess: true }, 'l:1')).toEqual({ ...play, guess: true, row: 'l:1' });
		expect(playArgs({ ...play, guess: false }, 'l:1')).toEqual({
			...play,
			guess: false,
			cardRow: 'l:1'
		});
	});
});

describe('letGo', () => {
	const deps = () => ({ onProgress: vi.fn(), onBusy: vi.fn(), onUnanswered: vi.fn() });

	it('frees the card and says so while the viewer is still there', () => {
		const d = deps();
		letGo(d, () => true);
		expect(d.onProgress).toHaveBeenCalledWith(null);
		expect(d.onBusy).toHaveBeenCalledWith(null);
		expect(d.onUnanswered).toHaveBeenCalledOnce();
	});

	it('frees the card and says nothing once the viewer moved on', () => {
		const d = deps();
		letGo(d, () => false);
		expect(d.onBusy).toHaveBeenCalledWith(null);
		expect(d.onUnanswered).not.toHaveBeenCalled();
	});

	it('frees the card with nothing to say it through', () => {
		const onBusy = vi.fn();
		letGo({ onProgress: vi.fn(), onBusy }, () => true);
		expect(onBusy).toHaveBeenCalledWith(null);
	});
});

describe('airingAsked', () => {
	const FIVE: AiringStatus = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
	const show = { id: 'k1', status: 'current' } as Parameters<typeof airingAsked>[1];

	it("is the reader the show's airing read gives", async () => {
		const read = await airingAsked(async () => () => FIVE, show);
		expect(read?.()).toEqual(FIVE);
	});

	it('is null when none is asked, or the read fails: nothing known gates nothing', async () => {
		expect(await airingAsked(undefined, show)).toBeNull();
		expect(await airingAsked(() => Promise.reject(new Error('down')), show)).toBeNull();
	});
});

describe('clickCap', () => {
	const aired = (n: number): AiringStatus => ({
		aired: n,
		next_episode: n + 1,
		next_airing_at: null,
		upcoming: []
	});
	const count = fc.option(fc.integer({ min: 0, max: 500 }), { nil: null });

	it("raises the settled count through stepsCap, else the show's, then stops it at the aired count", () => {
		const raise = (_id: string, cap: number | null) => (cap === null ? null : cap + 3);
		expect(clickCap(raise, { id: 'k1', episode_count: 24 }, 5, () => aired(7))).toBe(7);
		expect(clickCap(raise, { id: 'k1', episode_count: 24 }, 5, () => aired(20))).toBe(8);
		expect(clickCap(raise, { id: 'k1', episode_count: 4 }, null, null)).toBe(7);
		expect(clickCap(undefined, { id: 'k1', episode_count: 24 }, null, () => null)).toBe(24);
	});

	it('never reaches past a known aired count, however far stepsCap raises', () => {
		fc.assert(
			fc.property(count, count, count, fc.nat(500), (settled, announced, raised, out) => {
				const cap = clickCap(
					() => raised,
					{ id: 'k1', episode_count: announced },
					settled,
					() => aired(out)
				);
				expect(cap).toBe(raised === null ? out : Math.min(raised, out));
			})
		);
	});
});

describe('ownAudioOf', () => {
	it("is the show's own audio, and nothing for a show that follows the default (property)", () => {
		fc.assert(
			fc.property(fc.option(audio, { nil: undefined }), (own) => {
				expect(ownAudioOf((_id, fallback) => own ?? fallback, 'k1')).toBe(own);
			})
		);
	});

	it('is nothing when no show audio can be asked', () => {
		expect(ownAudioOf(undefined, 'k1')).toBeUndefined();
	});
});
