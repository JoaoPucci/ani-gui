// The episode a link offer's card plays on: the one the surface named,
// else the one the backend answers a Continue click on the card plays.
// Where that click goes is the backend's rule (offer/steps.rs, its own
// tests); the fake answers as it does.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import fc from 'fast-check';
import { OfferEpisode, shownFrom, UNANSWERED } from './link-episode';
import type { LinkOffer } from './link-offer';
import { fakeSteps } from '../../test/steps-fake';

const CARD: HistoryEntry = { id: 'listing:frieren-1', title: 'Frieren', ep_no: '4' };
const offer = (count: number | null): LinkOffer => ({
	entry: CARD,
	current: { id: '7', canonical_title: 'Frieren', episode_count: count } as KitsuAnimeRef
});

describe('OfferEpisode', () => {
	it('asks with the guessed show count and the row episode, and reads the answer', async () => {
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const episode = new OfferEpisode(ask);
		expect(episode.label(null)).toBe('');
		await episode.ask(offer(28));
		expect(ask.mock.calls[0][0]).toEqual([
			{ cap: 28, last_watched: 4, left_part_way: false, kitsu_id: '7' }
		]);
		expect(episode.now(null)).toBe(5);
		expect(episode.label(null)).toBe('5');
		expect(episode.number(null)).toBe(5);
	});

	it('names the guessed show, and the audio and copy its surface asks in, as a Continue click does', async () => {
		// With the video sources on, the steps route reads the files the
		// sources keep only for an ask naming the show, in the audio it
		// names, for the numbered copy: the card's Continue names them, so a
		// row finished at an extra beside a file of several episodes goes
		// past the file, and so must the picker's episode.
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const stepsAs = vi.fn((id: string) => (id === '7' ? { mode: 'dub', version: 'uncut' } : {}));
		const episode = new OfferEpisode(ask, stepsAs);
		await episode.ask(offer(28));
		expect(ask.mock.calls[0][0]).toEqual([
			{
				cap: 28,
				last_watched: 4,
				left_part_way: false,
				kitsu_id: '7',
				mode: 'dub',
				version: 'uncut'
			}
		]);
	});

	it('asks with the count the surface draws with, over the guessed show’s', async () => {
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const episode = new OfferEpisode(ask, (id) => (id === '7' ? { cap: 4 } : {}));
		await episode.ask(offer(28));
		expect(ask.mock.calls[0][0]).toEqual([
			{ cap: 4, last_watched: 4, left_part_way: false, kitsu_id: '7' }
		]);
		// Finished at the surface's last episode: that one again.
		expect(episode.now(null)).toBe(4);
	});

	it('takes the episode the surface named over the answer', async () => {
		const episode = new OfferEpisode(async (a) => fakeSteps(a));
		await episode.ask(offer(28));
		expect(episode.now(9)).toBe(9);
		expect(episode.label(9)).toBe('9');
		expect(episode.number(9)).toBe(9);
	});

	it('settles at once with no offer, asking nothing', async () => {
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const episode = new OfferEpisode(ask);
		await episode.ask(null);
		expect(ask).not.toHaveBeenCalled();
		expect(episode.now(null)).toBeUndefined();
	});

	it('answers the episode once it is answered, and null when it cannot be', async () => {
		let answer: () => void = () => {};
		const ask = vi.fn(
			(a: StepsAsk[]) =>
				new Promise<Steps[]>((resolve) => {
					answer = () => resolve(fakeSteps(a));
				})
		);
		const episode = new OfferEpisode(ask);
		void episode.ask(offer(28));
		const later = episode.number(null);
		expect(later).toBeInstanceOf(Promise);
		answer();
		await expect(later).resolves.toBe(5);

		const down = new OfferEpisode(() => Promise.reject(new Error('sidecar gone')));
		void down.ask(offer(28));
		await expect(down.number(null)).resolves.toBeNull();
	});
});

describe('OfferEpisode, while its answer is asked again', () => {
	afterEach(() => vi.useRealTimers());

	it('words no episode from the lapsed answer, and the new answer once it is in', async () => {
		// With the video sources on, an answer can say when to ask again
		// (one that read a hole). While that question is out, the picker's
		// words name no episode, as no page names one from a lapsed answer
		// that question may not give again, and what an action reads
		// (`now`) names none either, until the new answer is in.
		vi.useFakeTimers();
		let asked = 0;
		let answer!: () => void;
		const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
			asked += 1;
			if (asked === 1) return Promise.resolve(fakeSteps(a).map((s) => ({ ...s, recheck_in: 30 })));
			return new Promise<Steps[]>((resolve) => (answer = () => resolve(fakeSteps(a))));
		});
		const episode = new OfferEpisode(ask);
		await episode.ask(offer(28));
		const lastOf = (_id: string, n: number) => n + 1;
		expect(episode.label(null)).toBe('5');
		const unit = episode.unit(offer(28), null, lastOf);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(ask).toHaveBeenCalledTimes(2);
		expect(episode.now(null)).toBeUndefined();
		expect(episode.label(null)).toBe('');
		expect(episode.unit(offer(28), null, lastOf)).toEqual(episode.unit(null, null, lastOf));
		answer();
		await vi.advanceTimersByTimeAsync(0);
		expect(episode.label(null)).toBe('5');
		expect(episode.unit(offer(28), null, lastOf)).toEqual(unit);
	});
});

describe('OfferEpisode, once its answer is asked again and that fails', () => {
	afterEach(() => vi.useRealTimers());

	it('words no episode, as when the backend cannot be asked', async () => {
		vi.useFakeTimers();
		let asked = 0;
		const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
			asked += 1;
			if (asked === 1) return Promise.resolve(fakeSteps(a).map((s) => ({ ...s, recheck_in: 30 })));
			return Promise.reject(new Error('gone'));
		});
		const episode = new OfferEpisode(ask);
		await episode.ask(offer(28));
		expect(episode.label(null)).toBe('5');
		await vi.advanceTimersByTimeAsync(30_000);
		expect(ask).toHaveBeenCalledTimes(2);
		expect(episode.label(null)).toBe('');
	});
});

describe('OfferEpisode, once its question changed', () => {
	it('words no answer to the question before, when the new one fails', async () => {
		// Asked first with the guessed show's count, then, as the picker
		// opens, with the surface's: an answer to the first is not one to
		// the second, and the picker names none while the second fails.
		const surface: { cap?: number } = {};
		let calls = 0;
		const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
			calls += 1;
			return calls === 1 ? Promise.resolve(fakeSteps(a)) : Promise.reject(new Error('gone'));
		});
		const episode = new OfferEpisode(ask, () => ({ ...surface }));
		await episode.ask(offer(28));
		expect(episode.label(null)).toBe('5');
		surface.cap = 4;
		await episode.ask(offer(28));
		expect(ask).toHaveBeenCalledTimes(2);
		expect(episode.label(null)).toBe('');
		expect(episode.unit(offer(28), null, (_id, n) => n + 1)).toEqual(
			new OfferEpisode(ask).unit(offer(28), null, (_id, n) => n + 1)
		);
	});
});

describe('OfferEpisode, when the surface could not say', () => {
	afterEach(() => vi.useRealTimers());

	it('names none, with an answer in hand', async () => {
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const episode = new OfferEpisode(ask);
		await episode.ask(offer(28));
		expect(episode.now(null)).toBe(5);
		expect(episode.now(UNANSWERED)).toBeUndefined();
		expect(episode.label(UNANSWERED)).toBe('');
		expect(episode.number(UNANSWERED)).toBeNull();
		// The answer's video holds 5 and 6: the picker draws none of it.
		const lastOf = () => 6;
		expect(episode.unit(offer(28), null, lastOf)).not.toEqual(episode.unit(null, null));
		expect(episode.unit(offer(28), UNANSWERED, lastOf)).toEqual(episode.unit(null, null));
	});

	it('asks nothing once the backend could not be asked, where naming none asks again', async () => {
		vi.useFakeTimers();
		const ask = vi.fn((): Promise<Steps[]> => Promise.reject(new Error('gone')));
		const episode = new OfferEpisode(ask);
		const settled = episode.ask(offer(28));
		await vi.advanceTimersByTimeAsync(30_000);
		await settled;
		const calls = ask.mock.calls.length;
		expect(episode.number(UNANSWERED)).toBeNull();
		await vi.advanceTimersByTimeAsync(30_000);
		expect(ask).toHaveBeenCalledTimes(calls);
		const named = episode.number(null);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(await named).toBeNull();
		expect(ask.mock.calls.length).toBeGreaterThan(calls);
	});
});

describe('shownFrom', () => {
	it('is the episode a surface named, none for none, and unanswered for one that could not say', () => {
		fc.assert(
			fc.property(fc.option(fc.integer({ min: 0, max: 5000 }), { nil: undefined }), (named) => {
				expect(shownFrom(named)).toBe(named ?? null);
			})
		);
		expect(shownFrom(null)).toBe(UNANSWERED);
	});
});

describe('OfferEpisode, when a callback of the surface throws', () => {
	// The picker's session awaits the ask as it opens and as an offer
	// arrives, from a page that starts it with `void`: a throw names no
	// episode, as a question that could not be asked does, and is said
	// once. An answer to the question before is not read as this one's.
	const boom = () => {
		throw new Error('the page could not take it');
	};

	it('names no episode, asks nothing more, and says why once', async () => {
		for (const make of [
			(ask: (a: StepsAsk[]) => Promise<Steps[]>) => new OfferEpisode(ask, boom),
			(ask: (a: StepsAsk[]) => Promise<Steps[]>) => new OfferEpisode(ask, undefined, boom)
		]) {
			const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			try {
				const episode = make(ask);
				await expect(episode.ask(offer(28))).resolves.toBeUndefined();
				expect(ask).not.toHaveBeenCalled();
				expect(episode.now(null)).toBeUndefined();
				expect(logged).toHaveBeenCalledTimes(1);
			} finally {
				logged.mockRestore();
			}
		}
	});

	it('reads no answer to the question before as this one', async () => {
		let breaks = false;
		const ask = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const episode = new OfferEpisode(ask, undefined, () => (breaks ? boom() : false));
		await episode.ask(offer(28));
		expect(episode.now(null)).toBe(5);
		breaks = true;
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await episode.ask(offer(12));
			expect(episode.now(null)).toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});
