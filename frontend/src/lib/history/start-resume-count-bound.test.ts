// A Continue click whose card has no exact count looks the count up
// before it plays. With the video sources on, nothing bounds that
// lookup in the backend: the sources are asked one after another, each
// behind its site's pacer, and a lookup can stay out for good, the card
// and every other one busy all the while. It has the bound every check
// a viewer waits on has ($lib/availability/check-bound): past it the
// lookup's request is ended, nothing plays, the cards are let go and the
// viewer is told the episode could not be checked, as a held card's
// check again ends ($lib/history/continue-held).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeStartResume, type StartResumeDeps } from './start-resume';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fakeSteps } from '../../test/steps-fake';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

const entry: HistoryEntry = { id: 'h1', ep_no: '4', title: 'Show' };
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

type Count = { count: number | null; approximate: boolean };

/** A click whose count lookup answers through `lookup`, which is handed
 *  the signal the click asks it with. `did` lists what the click asked
 *  for, played or recorded, in order. */
function harness(lookup: (signal: AbortSignal | undefined) => Promise<Count>) {
	const did: string[] = [];
	const busy: (string | null)[] = [];
	const told: string[] = [];
	const signals: (AbortSignal | undefined)[] = [];
	const note =
		<T>(what: string, answer: T) =>
		async () => {
			did.push(what);
			return answer;
		};
	const deps: StartResumeDeps = {
		isBusy: () => busy.at(-1) != null,
		onBusy: (id) => busy.push(id),
		onProgress: () => {},
		onFailure: () => void told.push('failure'),
		onUnanswered: () => void told.push('could not check'),
		gaveUp: () => void told.push('gave up'),
		getSettings: async () => ({ mode: 'sub' }),
		getPlayableCount: () => null,
		setPlayableCount: () => void did.push('cap kept'),
		fetchInteractiveCount: (_match, _mode, _keep, signal?: AbortSignal) => {
			signals.push(signal);
			did.push('count');
			return lookup(signal);
		},
		steps: async (asks) => {
			did.push('steps');
			return fakeSteps(asks);
		},
		resolvePlay: async (args) => {
			did.push(`play ${args.episode}`);
			return { session_id: 's1' };
		},
		markWatched: note('watched', undefined),
		syncTrackers: note('trackers', undefined),
		navigateToSession: note('player', undefined),
		landed: () => true
	};
	const click = (over: Partial<StartResumeDeps> = {}) =>
		makeStartResume({ ...deps, ...over })(entry, match, 12, false);
	return { did, busy, told, signals, click };
}

/** A lookup that never answers, unless its signal ends it. */
const never = (signal: AbortSignal | undefined) =>
	new Promise<Count>((_resolve, reject) =>
		signal?.addEventListener('abort', () => reject(new DOMException('ended', 'AbortError')))
	);

describe('a Continue click whose count lookup does not answer', () => {
	it('gives up at the check bound: the request is ended, the cards let go, the viewer told', async () => {
		const h = harness(never);
		let over = false;
		void h.click().then(() => (over = true));
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1);
		expect(h.busy).toEqual(['k1']);
		expect(h.told).toEqual([]);
		expect(h.signals[0]?.aborted).toBe(false);

		await vi.advanceTimersByTimeAsync(1);
		expect(over).toBe(true);
		expect(h.signals[0]?.aborted).toBe(true);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.told).toEqual(['could not check']);
		// Nothing goes by a count nobody gave: no steps, no play, no cap.
		expect(h.did).toEqual(['count']);
	});

	it('says nothing to a viewer who left meanwhile, and still lets the cards go', async () => {
		let here = true;
		const h = harness(never);
		void h.click({ claimNavigation: () => () => here });
		await vi.advanceTimersByTimeAsync(1000);
		here = false;
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS);
		expect(h.busy).toEqual(['k1', null]);
		expect(h.told).toEqual([]);
		expect(h.did).toEqual(['count']);
	});

	it('plays by a lookup that answers just inside the bound', async () => {
		const h = harness(
			() =>
				new Promise<Count>((resolve) =>
					setTimeout(() => resolve({ count: 12, approximate: false }), CHECK_BOUND_MS - 1)
				)
		);
		void h.click();
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS * 2);
		expect(h.signals[0]?.aborted).toBe(false);
		expect(h.told).toEqual([]);
		expect(h.did).toEqual([
			'count',
			'steps',
			'cap kept',
			'play 5',
			'player',
			'watched',
			'trackers'
		]);
	});

	it('still plays by the count the card knows when the lookup fails at once', async () => {
		const h = harness(() => Promise.reject(new Error('offline')));
		void h.click();
		await vi.advanceTimersByTimeAsync(0);
		expect(h.told).toEqual([]);
		expect(h.did).toContain('play 5');
	});

	it('is not revived by a lookup that answers past the bound', async () => {
		const h = harness(
			() =>
				new Promise<Count>((resolve) =>
					setTimeout(() => resolve({ count: 12, approximate: false }), CHECK_BOUND_MS + 1000)
				)
		);
		void h.click();
		await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS * 2);
		expect(h.told).toEqual(['could not check']);
		expect(h.did).toEqual(['count']);
	});
});
