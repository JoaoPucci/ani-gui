// A Continue click on Home reads the show's audio from the settings,
// with its loading overlay up and every other card disabled. The
// settings answer is not certain to come: the read has no limit of its
// own. After five seconds from the click, the click gives up. It plays
// nothing, lets the cards go and says so.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { makeStartResume, type StartResumeDeps } from './start-resume';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fakeSteps } from '../../test/steps-fake';

/** How long a click waits for the settings. */
const WAIT_MS = 5000;

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const entry: HistoryEntry = { id: 'h1', ep_no: '4.5', title: 'Show' };
const match: KitsuAnimeRef = kitsuRefAnswer({
	id: 'k1',
	slug: 'slug-k1',
	canonical_title: 'Title k1',
	titles: {},
	episode_count: 12,
	subtype: 'TV',
	status: 'current',
	poster_image: null,
	start_date: null
});

type Settings = { mode: 'sub' | 'dub' };

/** A click whose settings `getSettings` answers. `did` lists what the
 *  click asked for, warmed, marked, played or recorded, in order. */
function harness(getSettings: () => Promise<Settings>) {
	const did: string[] = [];
	const busy: (string | null)[] = [];
	const gaveUp: string[] = [];
	const failed: unknown[] = [];
	const note =
		<T>(what: string, answer: T) =>
		async () => {
			did.push(what);
			return answer;
		};
	const deps: StartResumeDeps & { gaveUp: (title: string) => void } = {
		isBusy: () => busy.at(-1) != null,
		onBusy: (id) => busy.push(id),
		onProgress: () => {},
		onFailure: (_title, e) => void failed.push(e),
		failed: (_title, e) => void failed.push(e),
		gaveUp: (title) => void gaveUp.push(title),
		getSettings,
		airingFor: note('schedule', () => null),
		getPlayableCount: () => null,
		setPlayableCount: () => void did.push('cap kept'),
		fetchInteractiveCount: note('cap', { count: null, approximate: false }),
		steps: async (asks) => {
			did.push('steps');
			return fakeSteps(asks);
		},
		currentNumber: note('row', { ep_no: '4.5' }),
		warm: note('warm', undefined),
		markStarted: () => void did.push('started'),
		resolvePlay: async (args) => {
			did.push(`play ${args.mode}`);
			return { session_id: 's1' };
		},
		markWatched: note('watched', undefined),
		syncTrackers: note('trackers', undefined),
		navigateToSession: note('player', undefined),
		landed: () => true
	};
	const click = (over: Partial<StartResumeDeps> = {}, line?: Promise<string | null>) =>
		makeStartResume({ ...deps, ...over })(entry, match, 12, false, line);
	return { deps, did, busy, gaveUp, failed, click };
}

const never = () => new Promise<never>(() => {});
/** Answers `value` once `ms` have passed. */
const after = <T>(ms: number, value: T) =>
	new Promise<T>((resolve) => setTimeout(() => resolve(value), ms));

describe('a Continue click whose settings do not answer', () => {
	it('gives up after five seconds: the cards are let go, the viewer is told, nothing is done', async () => {
		const h = harness(never);
		let over = false;
		void h.click().then(() => (over = true));
		await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
		expect(h.busy).toEqual(['k1']);
		expect(h.gaveUp).toEqual([]);

		await vi.advanceTimersByTimeAsync(1);
		expect(over).toBe(true);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.gaveUp).toEqual(['Title k1']);
		expect(h.failed).toEqual([]);
		expect(h.did).toEqual([]);
	});

	it('counts the five seconds from the click, the wait for the card’s line included', async () => {
		const h = harness(never);
		void h.click({}, after<string | null>(2000, 'h1'));
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.gaveUp).toEqual(['Title k1']);
	});

	it('is not revived by an answer that comes late', async () => {
		const h = harness(() => after<Settings>(WAIT_MS + 1000, { mode: 'dub' }));
		void h.click();
		await vi.advanceTimersByTimeAsync(WAIT_MS * 3);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.gaveUp).toEqual(['Title k1']);
		expect(h.did).toEqual([]);
	});

	it('leaves a later click to play, once the settings are in', async () => {
		let settings: () => Promise<Settings> = never;
		const h = harness(() => settings());
		void h.click();
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		settings = async () => ({ mode: 'dub' });
		await h.click();
		expect(h.did).toContain('play dub');
		expect(h.did).toContain('player');
		expect(h.gaveUp).toEqual(['Title k1']);
	});

	it('says nothing to a viewer who left meanwhile, and lets the cards go', async () => {
		let here = true;
		const h = harness(never);
		void h.click({ claimNavigation: () => () => here });
		here = false;
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.gaveUp).toEqual([]);
		expect(h.did).toEqual([]);
	});

	it('plays in the settings’ audio when they answer in time, else gives up, whenever they answer (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.option(fc.integer({ min: 0, max: WAIT_MS * 3 }), { nil: null })
					.filter((ms) => ms !== WAIT_MS),
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.integer({ min: 0, max: 2000 }),
				async (ms, mode, lineMs) => {
					// The page's one read of them, out before the click asks.
					const read = ms === null ? never() : after<Settings>(ms, { mode });
					const h = harness(() => read);
					void h.click({}, after<string | null>(lineMs, 'h1'));
					await vi.advanceTimersByTimeAsync(WAIT_MS);
					const inTime = ms !== null && ms < WAIT_MS;
					const settled = [...h.did];
					if (inTime) {
						expect(h.gaveUp).toEqual([]);
						expect(settled).toContain(`play ${mode}`);
					} else {
						expect(h.gaveUp).toEqual(['Title k1']);
						expect(settled).toEqual([]);
						expect(h.busy).toEqual(['k1', null]);
					}
					// Whatever comes later changes nothing.
					await vi.advanceTimersByTimeAsync(WAIT_MS * 3);
					expect(h.did).toEqual(settled);
					expect(h.gaveUp).toHaveLength(inTime ? 0 : 1);
				}
			),
			{ numRuns: 60 }
		);
	});
});
