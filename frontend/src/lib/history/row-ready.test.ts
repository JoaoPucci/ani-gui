import { describe, expect, it, vi } from 'vitest';
import { makeContinueRowReadyHandler } from './row-ready';
import type { AiringStatus, HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';

import { episodeAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { ContinueRowReadyDeps } from './row-ready';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { askFakeSteps } from '../../test/steps-fake';

// The episode a card shows is the one its click plays, as the backend
// answers it for the row (offer/steps.rs, answered by its fake): the
// handler asks before it fetches, so each case lets that answer land.
const flush = () => new Promise((r) => setTimeout(r, 0));
function makeEntry(id: string, ep: string, title: string): HistoryEntry {
	return { id, ep_no: ep, title };
}

function makeMatch(id: string, episodeCount: number | null): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		slug: `slug-${id}`,
		canonical_title: `Title ${id}`,
		titles: {},
		episode_count: episodeCount,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});
}

function makeKitsuEpisode(number: number, relative = number): KitsuEpisode {
	return episodeAnswer({
		id: `ep-${number}`,
		number,
		relative_number: relative,
		canonical_title: `Episode ${number}`,
		thumbnail: null
	});
}

interface Spy {
	deps: Parameters<typeof makeContinueRowReadyHandler>[0];
	calls: {
		setMatch: [string, KitsuAnimeRef | null][];
		setPlayableCount: [string, number][];
		setEpisode: [string, KitsuEpisode | null][];
	};
	fetchKitsuEpisodes: ReturnType<typeof vi.fn>;
}

function makeSpy(
	history: HistoryEntry[],
	fetchImpl?: (
		kitsuId: string,
		page: number,
		opts?: { onRefill?: (eps: KitsuEpisode[]) => void; signal?: AbortSignal }
	) => Promise<KitsuEpisode[]>,
	leftPartWay?: (kitsuId: string, episode: number) => boolean
): Spy {
	const historyById = new Map(history.map((h) => [h.id, h]));
	const fetchKitsuEpisodes = vi.fn<NonNullable<ContinueRowReadyDeps['fetchKitsuEpisodes']>>(
		fetchImpl ?? (() => Promise.resolve([]))
	);
	const calls = {
		setMatch: [] as [string, KitsuAnimeRef | null][],
		setPlayableCount: [] as [string, number][],
		setEpisode: [] as [string, KitsuEpisode | null][]
	};
	return {
		deps: {
			historyById,
			steps: askFakeSteps,
			fetchKitsuEpisodes,
			setMatch: (id, m) => calls.setMatch.push([id, m]),
			setPlayableCount: (id, c) => calls.setPlayableCount.push([id, c]),
			setEpisode: (id, ep) => calls.setEpisode.push([id, ep]),
			leftPartWay
		},
		calls,
		fetchKitsuEpisodes
	};
}

describe('makeContinueRowReadyHandler', () => {
	it('null match: only setMatch is called, no episode fetch', async () => {
		// The extracted handler must
		// short-circuit for orphan rows. The page renders these as
		// /search-fallback links; there's no kitsu_id to fetch episodes
		// for and no count to surface.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry]);
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', null, null);
		await flush();

		expect(spy.calls.setMatch).toEqual([['hist-a', null]]);
		expect(spy.calls.setPlayableCount).toEqual([]);
		expect(spy.calls.setEpisode).toEqual([]);
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
	});

	it('match + count: surfaces both, fetches kitsu episodes for the next episode page', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setMatch).toEqual([['hist-a', match]]);
		expect(spy.calls.setPlayableCount).toEqual([['hist-a', 12]]);
		// last_watched=5, cap=12 → Continue's episode is 6. Page for ep 6
		// is Math.ceil(6 / EPISODES_KITSU_PAGE_SIZE) = 1.
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledWith('k-a', 1, expect.anything());
		expect(spy.calls.setEpisode).toEqual([['hist-a', expect.objectContaining({ number: 6 })]]);
	});

	it('match with null playableCount: omits setPlayableCount but still fetches episodes using match.episode_count', async () => {
		// Cache-miss row whose live probe didn't return a count. The
		// cap falls back to match.episode_count (Kitsu's announced
		// total) for the episode-fetch decision, mirroring the
		// template's cap (`resumeCap`, with no airing known).
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, null);
		await flush();

		expect(spy.calls.setMatch).toEqual([['hist-a', match]]);
		expect(spy.calls.setPlayableCount).toEqual([]);
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledWith('k-a', 1, expect.anything());
	});

	it('entry not in historyById: setMatch fires but no episode fetch (stale callback)', async () => {
		// onRowReady can fire after the page has navigated away or
		// the history map has rotated. setMatch is still safe to call
		// (it just writes a stale entry into the map which the page
		// no longer reads); skipping the episode fetch avoids a wasted
		// IPC.
		const spy = makeSpy([]);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-orphan', 12);

		handle('hist-missing', match, 12);
		await flush();

		expect(spy.calls.setMatch).toEqual([['hist-missing', match]]);
		expect(spy.calls.setPlayableCount).toEqual([['hist-missing', 12]]);
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
	});

	it('falls back to relative_number when the episode list has no number match', async () => {
		// Kitsu's episodes endpoint sometimes returns a list whose
		// `number` field is absolute across the parent show while
		// `relative_number` is the per-cour index. The page's render
		// rule and the original inline handler both use the relative
		// fallback as a last resort.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () =>
			Promise.resolve([
				episodeAnswer({
					id: 'wrong-1',
					number: 26,
					relative_number: 6,
					canonical_title: 'rel-6',
					thumbnail: null
				})
			])
		);
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setEpisode).toEqual([
			['hist-a', expect.objectContaining({ relative_number: 6 })]
		]);
	});

	it('falls through to null when the episode list has no matching number', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(99, 99)]));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setEpisode).toEqual([['hist-a', null]]);
	});

	it('names the episode each answer was fetched for, a found one or none', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const forEpisode: (number | undefined)[] = [];
		const found = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		found.deps.setEpisode = (_id, _ep, n) => forEpisode.push(n);
		makeContinueRowReadyHandler(found.deps)('hist-a', match, 12);
		const failed = makeSpy([entry], () => Promise.reject(new Error('network')));
		failed.deps.setEpisode = (_id, _ep, n) => forEpisode.push(n);
		makeContinueRowReadyHandler(failed.deps)('hist-a', match, 12);
		await vi.waitFor(() => expect(forEpisode).toHaveLength(2));
		// An answer of "nothing" names its episode too: without it, a
		// card could not tell a stale "nothing" from its own.
		expect(forEpisode).toEqual([6, 6]);
	});

	it('fetch rejection: sets episode null (the row degrades to no thumbnail rather than throwing)', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.reject(new Error('network')));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setEpisode).toEqual([['hist-a', null]]);
	});

	it('malformed ep_no (NaN-parse): treats the row as no-history, fetches episode 1', async () => {
		// A user-edited or otherwise malformed
		// ep_no ('abc', '0', empty) must not surface a phantom "watched
		// episode 1, ready for episode 2" state. The detail page's
		// asks with the raw row read as no episode, and the backend
		// answers episode 1. The home handler must do the same so both
		// Continue surfaces agree on a malformed row.
		const entry = makeEntry('hist-a', 'abc', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(1)]));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setMatch).toEqual([['hist-a', match]]);
		expect(spy.calls.setPlayableCount).toEqual([['hist-a', 12]]);
		// No episode, cap 12 → 1; ceil(1/20) → page 1; setEpisode
		// receives the ep-1 row, not an ep-2 lookup that would miss.
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledWith('k-a', 1, expect.anything());
		expect(spy.calls.setEpisode).toEqual([['hist-a', expect.objectContaining({ number: 1 })]]);
	});

	it('ep_no="0" is treated as no-history (as Continue reads an episode below 1)', async () => {
		const entry = makeEntry('hist-a', '0', 'Show A');
		const match = makeMatch('k-a', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(1)]));
		const handle = makeContinueRowReadyHandler(spy.deps);

		handle('hist-a', match, 12);
		await flush();

		expect(spy.calls.setEpisode).toEqual([['hist-a', expect.objectContaining({ number: 1 })]]);
	});
});

describe('refinement re-fire (render-then-refine)', () => {
	function defer<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
		let resolveFn!: (v: T) => void;
		const promise = new Promise<T>((res) => {
			resolveFn = res;
		});
		return { promise, resolve: resolveFn };
	}

	it('a stale first episode fetch loses to the refinement fetch', async () => {
		// The loader now calls the handler twice per probed row: once
		// at match-release (count null), once when the probe refines
		// the cap. Each call starts an episode fetch; if the FIRST
		// fetch resolves LAST, its stale episode must not overwrite
		// the refinement's. Guarded by a per-entry token.
		const entry = makeEntry('h1', '12', 'Show');
		const match = makeMatch('k1', 24);
		const first = defer<KitsuEpisode[]>();
		const second = defer<KitsuEpisode[]>();
		const fetchKitsuEpisodes = vi
			.fn<ContinueRowReadyDeps['fetchKitsuEpisodes']>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const episodes: [string, KitsuEpisode | null][] = [];
		const handler = makeContinueRowReadyHandler({
			historyById: new Map([[entry.id, entry]]),
			steps: askFakeSteps,
			fetchKitsuEpisodes,
			setMatch: () => {},
			setPlayableCount: () => {},
			setEpisode: (id, ep) => episodes.push([id, ep])
		});

		// Release: cap falls back to match.episode_count (24) → next 13.
		handler(entry.id, match, null);
		// Refinement: cap 12 → watched 12 of 12 → replay 12.
		handler(entry.id, match, 12);

		// Refinement's fetch lands first…
		second.resolve([makeKitsuEpisode(12)]);
		await flush();
		// …then the stale release-time fetch straggles in.
		first.resolve([makeKitsuEpisode(13)]);
		await flush();

		expect(episodes.at(-1)).toEqual(['h1', makeKitsuEpisode(12)]);
	});
	it('an unchanged target reuses the in-flight fetch instead of restarting it', async () => {
		// The common refinement is a NO-OP for the target: the probe
		// reports the same count Kitsu already gave, or the user is
		// below both caps, so nextEpisode and its page are unchanged.
		// Replacing the token there starts a second identical request
		// — double the cold-cache episode traffic for most Continue
		// rows — and hands the row's outcome to the newer request. If
		// that one fails while the original succeeds, the catch writes
		// null and the successful response is discarded as stale.
		const entry = makeEntry('h1', '5', 'Show');
		const match = makeMatch('k1', 24);
		const first = defer<KitsuEpisode[]>();
		// mockImplementationOnce, not mockReturnValueOnce: the rejected
		// promise must only exist if the handler actually calls it.
		const fetchKitsuEpisodes = vi
			.fn<ContinueRowReadyDeps['fetchKitsuEpisodes']>()
			.mockReturnValueOnce(first.promise)
			.mockImplementationOnce(() => Promise.reject(new Error('refinement request failed')));
		const episodes: [string, KitsuEpisode | null][] = [];
		const handler = makeContinueRowReadyHandler({
			historyById: new Map([[entry.id, entry]]),
			steps: askFakeSteps,
			fetchKitsuEpisodes,
			setMatch: () => {},
			setPlayableCount: () => {},
			setEpisode: (id, ep) => episodes.push([id, ep])
		});

		// Release: cap 24 → next 6. Refinement: cap 24 again → next 6.
		handler(entry.id, match, null);
		handler(entry.id, match, 24);

		await flush();
		expect(fetchKitsuEpisodes).toHaveBeenCalledTimes(1);

		first.resolve([makeKitsuEpisode(6)]);
		await flush();

		expect(episodes.at(-1)).toEqual(['h1', makeKitsuEpisode(6)]);
	});

	it('a changed target still supersedes the in-flight fetch', async () => {
		// Reuse is keyed on the target, not on "a request exists" —
		// a refinement that genuinely moves the episode must still
		// start its own fetch and win.
		const entry = makeEntry('h1', '12', 'Show');
		const match = makeMatch('k1', 24);
		const first = defer<KitsuEpisode[]>();
		const second = defer<KitsuEpisode[]>();
		const fetchKitsuEpisodes = vi
			.fn<ContinueRowReadyDeps['fetchKitsuEpisodes']>()
			.mockReturnValueOnce(first.promise)
			.mockReturnValueOnce(second.promise);
		const episodes: [string, KitsuEpisode | null][] = [];
		const handler = makeContinueRowReadyHandler({
			historyById: new Map([[entry.id, entry]]),
			steps: askFakeSteps,
			fetchKitsuEpisodes,
			setMatch: () => {},
			setPlayableCount: () => {},
			setEpisode: (id, ep) => episodes.push([id, ep])
		});

		handler(entry.id, match, null); // next 13
		handler(entry.id, match, 12); // next 12 — a real change

		await flush();
		expect(fetchKitsuEpisodes).toHaveBeenCalledTimes(2);

		second.resolve([makeKitsuEpisode(12)]);
		await flush();
		first.resolve([makeKitsuEpisode(13)]);
		await flush();

		expect(episodes.at(-1)).toEqual(['h1', makeKitsuEpisode(12)]);
	});

	it('a settled target is re-fetched when the row fires again', async () => {
		// Reuse must not become a permanent cache: once the request
		// has settled there is nothing in flight to share, so a later
		// re-fire for the same target has to issue a fresh request.
		const entry = makeEntry('h1', '5', 'Show');
		const match = makeMatch('k1', 24);
		const fetchKitsuEpisodes = vi.fn<NonNullable<ContinueRowReadyDeps['fetchKitsuEpisodes']>>(() =>
			Promise.resolve([makeKitsuEpisode(6)])
		);
		const handler = makeContinueRowReadyHandler({
			historyById: new Map([[entry.id, entry]]),
			steps: askFakeSteps,
			fetchKitsuEpisodes,
			setMatch: () => {},
			setPlayableCount: () => {},
			setEpisode: () => {}
		});

		handler(entry.id, match, 24);
		await flush();
		handler(entry.id, match, 24);

		await flush();
		expect(fetchKitsuEpisodes).toHaveBeenCalledTimes(2);
	});
});

describe("makeContinueRowReadyHandler — the episode is the backend's", () => {
	it("fetches and names the episode the backend answers for the row's Continue", async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(9)]));
		const steps = vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 10 } }))
		);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps });
		handle('hist-a', makeMatch('k-a', 24), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(steps).toHaveBeenCalledWith([
			{ cap: 12, last_watched: 5, left_part_way: false, kitsu_id: 'k-a' }
		]);
		expect(spy.calls.setEpisode[0]).toEqual(['hist-a', expect.objectContaining({ number: 9 })]);
	});

	it('asks with the cap Continue reads past a gap, as the card asks', async () => {
		const entry = makeEntry('hist-a', '6', 'Show A');
		const spy = makeSpy([entry]);
		const steps = vi.fn(askFakeSteps);
		const stepsCap = vi.fn((kitsuId: string, cap: number | null) =>
			kitsuId === 'k-a' && cap === 4 ? 10 : cap
		);
		makeContinueRowReadyHandler({ ...spy.deps, steps, stepsCap })(
			'hist-a',
			makeMatch('k-a', 24),
			4
		);
		await flush();
		expect(steps).toHaveBeenCalledWith([
			expect.objectContaining({ cap: 10, last_watched: 6, kitsu_id: 'k-a' })
		]);
	});

	it("asks with Kitsu's count until the playable count is in", async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry]);
		const steps = vi.fn(askFakeSteps);
		makeContinueRowReadyHandler({ ...spy.deps, steps, modeOf: () => 'dub' })(
			'hist-a',
			makeMatch('k-a', 24),
			null
		);
		await flush();
		expect(steps).toHaveBeenCalledWith([
			{ cap: 24, last_watched: 5, left_part_way: false, kitsu_id: 'k-a', mode: 'dub' }
		]);
	});

	it("names the card's copy, as its play names it", async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry]);
		const steps = vi.fn(askFakeSteps);
		makeContinueRowReadyHandler({ ...spy.deps, steps, versionOf: () => 'uncensored' })(
			'hist-a',
			makeMatch('k-a', 24),
			null
		);
		await flush();
		expect(steps).toHaveBeenCalledWith([
			{ cap: 24, last_watched: 5, left_part_way: false, kitsu_id: 'k-a', version: 'uncensored' }
		]);
	});

	it('fetches nothing, and leaves the card as it is, when the backend cannot be asked', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry]);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: () => Promise.reject(new Error('sidecar gone'))
		});
		handle('hist-a', makeMatch('k-a', 24), 12);
		await flush();
		expect(spy.calls.setMatch).toHaveLength(1);
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		expect(spy.calls.setEpisode).toEqual([]);
	});

	it("drops an answer for the row that lands after a later one's", async () => {
		const entry = makeEntry('h1', '12', 'Show');
		const spy = makeSpy([entry], (_k, page) => Promise.resolve([makeKitsuEpisode(page * 12)]));
		const pending: ((episode: number) => void)[] = [];
		const steps = (asks: StepsAsk[]) =>
			new Promise<Steps[]>((resolve) =>
				pending.push((episode) =>
					resolve(asks.map(() => ({ resume: { episode }, download: { from: 1, to: 10 } })))
				)
			);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps });
		handle('h1', makeMatch('k1', 24), null);
		handle('h1', makeMatch('k1', 24), 12);
		// The refinement's answer (replay 12) lands first, then the
		// release's (13) straggles in: the card keeps 12.
		pending[1](12);
		await flush();
		pending[0](13);
		await flush();
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
		expect(spy.calls.setEpisode.at(-1)).toEqual(['h1', expect.objectContaining({ number: 12 })]);
	});

	it("drops a fire's answer that lands after a later retarget's, and a retarget's after a later fire's", async () => {
		const entry = makeEntry('h1', '12', 'Show');
		const spy = makeSpy([entry], (_k, page) => Promise.resolve([makeKitsuEpisode(page * 12)]));
		const pending: ((episode: number) => void)[] = [];
		const steps = (asks: StepsAsk[]) =>
			new Promise<Steps[]>((resolve) =>
				pending.push((episode) =>
					resolve(asks.map(() => ({ resume: { episode }, download: { from: 1, to: 10 } })))
				)
			);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps });
		const match = makeMatch('k1', 24);
		handle('h1', match, null);
		handle.retarget('h1', match, 12);
		// The retarget's answer (replay 12) lands first, then the fire's
		// (13) straggles in: the card keeps 12.
		pending[1](12);
		await flush();
		pending[0](13);
		await flush();
		expect(spy.calls.setEpisode.at(-1)).toEqual(['h1', expect.objectContaining({ number: 12 })]);
		// And a fire after a retarget: the retarget's answer landing last
		// is dropped.
		handle.retarget('h1', match, 12);
		handle('h1', match, 12);
		pending[3](12);
		await flush();
		pending[2](24);
		await flush();
		expect(spy.calls.setEpisode.at(-1)).toEqual(['h1', expect.objectContaining({ number: 12 })]);
		// Neither straggler was read for the card.
		expect(spy.fetchKitsuEpisodes.mock.calls.map(([, page]) => page)).not.toContain(2);
	});

	it("drops an answer for the row that lands after a later one's failed", async () => {
		const entry = makeEntry('h1', '12', 'Show');
		const spy = makeSpy([entry], (_k, page) => Promise.resolve([makeKitsuEpisode(page * 12)]));
		const pending: ((episode: number | null) => void)[] = [];
		const steps = (asks: StepsAsk[]) =>
			new Promise<Steps[]>((resolve, reject) =>
				pending.push((episode) =>
					episode === null
						? reject(new Error('sidecar gone'))
						: resolve(asks.map(() => ({ resume: { episode }, download: { from: 1, to: 10 } })))
				)
			);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps });
		handle('h1', makeMatch('k1', 24), null);
		handle('h1', makeMatch('k1', 24), 12);
		// The refinement's ask fails, then the release's answer (13)
		// straggles in: it is for a row as it no longer reads, and the
		// card is left as it is.
		pending[1](null);
		await flush();
		pending[0](13);
		await flush();
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		expect(spy.calls.setEpisode).toEqual([]);
	});
});

describe('makeContinueRowReadyHandler — a row whose ask failed', () => {
	/** A backend that fails the first `failing` asks, then answers. */
	function failingFirst(failing: number) {
		const state = { asked: 0 };
		const steps = (asks: StepsAsk[]): Promise<Steps[]> => {
			state.asked += 1;
			if (state.asked <= failing) return Promise.reject(new Error('sidecar gone'));
			return askFakeSteps(asks);
		};
		return { state, steps };
	}

	it('asks again on the longer pauses until answered, then reads the episode once', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			const backend = failingFirst(2);
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: backend.steps,
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			expect(backend.state.asked).toBe(1);
			expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
			// Five seconds on: asked again, failing again.
			await vi.advanceTimersByTimeAsync(5_000);
			expect(backend.state.asked).toBe(2);
			expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
			// Fifteen more: answered, and the episode read once.
			await vi.advanceTimersByTimeAsync(15_000);
			expect(backend.state.asked).toBe(3);
			expect(spy.calls.setEpisode).toEqual([['h1', makeKitsuEpisode(6)]]);
			// Answered: nothing more is asked.
			await vi.advanceTimersByTimeAsync(300_000);
			expect(backend.state.asked).toBe(3);
			expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks nothing again once the page has gone, or once a later ask replaced it', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const gone = new AbortController();
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			const backend = failingFirst(1);
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: backend.steps,
				signal: gone.signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			gone.abort();
			await vi.advanceTimersByTimeAsync(300_000);
			expect(backend.state.asked).toBe(1);

			// Replaced: a later ask for the row answers before the pause
			// ends, and the failed one is not asked again.
			const other = failingFirst(1);
			const spy2 = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			const handle2 = makeContinueRowReadyHandler({
				...spy2.deps,
				steps: other.steps,
				signal: new AbortController().signal
			});
			handle2('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			handle2.retarget('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			expect(other.state.asked).toBe(2);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(other.state.asked).toBe(2);
			expect(spy2.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("makeContinueRowReadyHandler — a row's earlier ask, failed or still out", () => {
	it('asks nothing again for a show the row was linked away from, nor reads it', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], (kitsuId) =>
				Promise.resolve([{ ...makeKitsuEpisode(6), id: `${kitsuId}-6` }])
			);
			let failing = true;
			const asked: string[] = [];
			const checked = new Set(['h1']);
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					asked.push(...asks.map((a) => a.kitsu_id ?? ''));
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				checked: (row) => checked.has(row),
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			// Linked to k2: its check is out, so the card waits and asks
			// nothing; the backend then answers again.
			checked.delete('h1');
			handle('h1', makeMatch('k2', 24), null);
			failing = false;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toEqual(['k1']);
			expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
			expect(spy.calls.setEpisode).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('drops an answer for the show it was linked away from that lands after the link', async () => {
		const entry = makeEntry('h1', '5', 'Show');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		let land!: () => void;
		const checked = new Set(['h1']);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: (asks) =>
				new Promise<Steps[]>(
					(r) =>
						(land = () =>
							r(asks.map(() => ({ resume: { episode: 6 }, download: { from: 1, to: 10 } }))))
				),
			checked: (row) => checked.has(row)
		});
		handle('h1', makeMatch('k1', 24), 12);
		checked.delete('h1');
		handle('h1', makeMatch('k2', 24), null);
		land();
		await flush();
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		expect(spy.calls.setEpisode).toEqual([]);
	});

	it('takes no answer for the show it was linked away from while the new show is still asked', async () => {
		// The earlier ask, for the show the row was linked away from, is
		// answered first: the card reads nothing of that show.
		const entry = makeEntry('h1', '5', 'Show');
		const spy = makeSpy([entry], (k) =>
			Promise.resolve([{ ...makeKitsuEpisode(6), id: `${k}-6` }])
		);
		const lands: (() => void)[] = [];
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: (asks) =>
				new Promise<Steps[]>((r) =>
					lands.push(() =>
						r(asks.map(() => ({ resume: { episode: 6 }, download: { from: 1, to: 10 } })))
					)
				)
		});
		handle('h1', makeMatch('k1', 24), 12);
		handle('h1', makeMatch('k2', 24), 12);
		lands[0]();
		await flush();
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		lands[1]();
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.fetchKitsuEpisodes.mock.calls.map((c) => c[0])).toEqual(['k2']);
	});

	it('asks a failed ask no more once a later ask for the row is out', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			let asked = 0;
			let land!: () => void;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					asked += 1;
					if (asked === 1) return Promise.reject(new Error('sidecar gone'));
					// The later ask stays out until the pause has passed.
					return new Promise<Steps[]>((r) => (land = () => void askFakeSteps(asks).then(r)));
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			handle.retarget('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(2);
			land();
			await vi.advanceTimersByTimeAsync(0);
			expect(spy.calls.setEpisode).toEqual([['h1', makeKitsuEpisode(6)]]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks a failed ask again for the row as the page reads it now, read again or not', async () => {
		vi.useFakeTimers();
		try {
			for (const epNo of ['5', '6']) {
				const entry = makeEntry('h1', '5', 'Show');
				const spy = makeSpy([entry], () =>
					Promise.resolve([makeKitsuEpisode(6), makeKitsuEpisode(7)])
				);
				let failing = true;
				const watched: (number | null | undefined)[] = [];
				const handle = makeContinueRowReadyHandler({
					...spy.deps,
					steps: (asks) => {
						watched.push(...asks.map((a) => a.last_watched));
						return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
					},
					signal: new AbortController().signal
				});
				handle('h1', makeMatch('k1', 24), 12);
				await vi.advanceTimersByTimeAsync(0);
				// The page reads its history again (a link elsewhere on Home):
				// the row is a new object, the same or with a later episode,
				// and is not fired again.
				spy.deps.historyById.set('h1', makeEntry('h1', epNo, 'Show'));
				failing = false;
				await vi.advanceTimersByTimeAsync(5_000);
				expect(watched).toEqual([5, Number(epNo)]);
				expect(spy.calls.setEpisode).toEqual([['h1', makeKitsuEpisode(Number(epNo) + 1)]]);
			}
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks a failed ask no more once the row is linked to another show', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			let asked = 0;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: () => {
					asked += 1;
					return Promise.reject(new Error('sidecar gone'));
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			// Linked elsewhere on Home: the row is read again naming another
			// show, before that show's match fires the row.
			spy.deps.historyById.set('h1', { ...makeEntry('h1', '5', 'Show'), kitsu_id: 'k2' });
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks a failed ask no more once the page no longer shows the row', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			let shown = true;
			let asked = 0;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: () => {
					asked += 1;
					return Promise.reject(new Error('sidecar gone'));
				},
				present: () => shown,
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			// Removed, or the history cleared: the page's map still holds it.
			shown = false;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('takes no answer, and asks nothing again, after a fire with no match or no row', async () => {
		vi.useFakeTimers();
		try {
			const answer = (asks: StepsAsk[]) =>
				asks.map(() => ({ resume: { episode: 6 }, download: { from: 1, to: 10 } }));
			for (const how of ['unmatched', 'gone'] as const) {
				// An answer still out when the fire lands.
				const entry = makeEntry('h1', '5', 'Show');
				const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
				let land!: () => void;
				const handle = makeContinueRowReadyHandler({
					...spy.deps,
					steps: (asks) => new Promise<Steps[]>((r) => (land = () => r(answer(asks)))),
					signal: new AbortController().signal
				});
				handle('h1', makeMatch('k1', 24), 12);
				if (how === 'gone') spy.deps.historyById.delete('h1');
				handle('h1', how === 'unmatched' ? null : makeMatch('k1', 24), 12);
				land();
				await vi.advanceTimersByTimeAsync(0);
				expect(spy.fetchKitsuEpisodes, how).not.toHaveBeenCalled();
			}
			// A failed ask, then an unmatched fire: not asked again.
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			let failing = true;
			let asked = 0;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					asked += 1;
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			handle('h1', null, null);
			failing = false;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(1);
			expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks nothing again for a row no longer in the history', async () => {
		vi.useFakeTimers();
		try {
			const entry = makeEntry('h1', '5', 'Show');
			const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
			let failing = true;
			let asked = 0;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					asked += 1;
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			// Gone from the page's map of rows (Home empties it only as its
			// history first loads; a removed row stays, see `present`).
			spy.deps.historyById.delete('h1');
			failing = false;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(1);
			expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('makeContinueRowReadyHandler — an episode left part-way', () => {
	it("shows the episode left part-way, the one the card's click plays", async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy(
			[entry],
			() => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]),
			(kitsuId, ep) => kitsuId === 'k-a' && ep === 5
		);
		const handle = makeContinueRowReadyHandler(spy.deps);
		handle('hist-a', makeMatch('k-a', 12), 12);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(5)]]);
	});
});

describe('makeContinueRowReadyHandler — a fractional extra in history', () => {
	it('asks whether the recap itself was left part-way, and shows it if so', async () => {
		const asked: number[] = [];
		const entry = makeEntry('hist-r', '7.5', 'Show R');
		const match = makeMatch('k-r', 12);
		const spy = makeSpy(
			[entry],
			() => Promise.resolve([makeKitsuEpisode(7), makeKitsuEpisode(8)]),
			(_id, ep) => {
				asked.push(ep);
				return ep === 7.5;
			}
		);
		const handle = makeContinueRowReadyHandler(spy.deps);
		handle('hist-r', match, 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(asked).toEqual([7.5]);
		// A recap has no Kitsu episode row of its own.
		expect(spy.calls.setEpisode).toEqual([['hist-r', null]]);
	});

	it('goes on from a recap to the whole episode after it', async () => {
		const entry = makeEntry('hist-r', '7.5', 'Show R');
		const match = makeMatch('k-r', 12);
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(7), makeKitsuEpisode(8)]));
		const handle = makeContinueRowReadyHandler(spy.deps);
		handle('hist-r', match, 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-r', expect.objectContaining({ number: 8 })]]);
	});
});

describe('makeContinueRowReadyHandler — a range-shaped row', () => {
	it('reads "1-12" by its first episode and goes on to 2', async () => {
		const entry = makeEntry('hist-g', '1-12', 'Show G');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(1), makeKitsuEpisode(2)]));
		makeContinueRowReadyHandler(spy.deps)('hist-g', makeMatch('k-g', 12), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-g', expect.objectContaining({ number: 2 })]]);
	});
});

describe('a held-back thumbnail landing later', () => {
	it('puts only the still on the card still showing its episode', async () => {
		const entry = makeEntry('hist-r', '5', 'Show R');
		let refill: ((eps: KitsuEpisode[]) => void) | undefined;
		const spy = makeSpy([entry], (_id, _page, opts) => {
			refill = opts?.onRefill;
			return Promise.resolve([makeKitsuEpisode(6)]);
		});
		const filledStills: [string, string, { original: string | null }][] = [];
		makeContinueRowReadyHandler({
			...spy.deps,
			fillThumbnail: (entryId, episodeId, thumbnail) =>
				filledStills.push([entryId, episodeId, thumbnail])
		})('hist-r', makeMatch('k-r', 12), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));

		const filled = { ...makeKitsuEpisode(6), thumbnail: { original: 'https://x/6.jpg' } };
		refill?.([filled]);
		// The still goes onto the card's episode; the episode itself is
		// not replaced.
		expect(filledStills).toEqual([['hist-r', 'ep-6', { original: 'https://x/6.jpg' }]]);
		expect(spy.calls.setEpisode).toHaveLength(1);
	});

	it('puts nothing on the card when the refill brought no still', async () => {
		const entry = makeEntry('hist-u', '5', 'Show U');
		let refill: ((eps: KitsuEpisode[]) => void) | undefined;
		const spy = makeSpy([entry], (_id, _page, opts) => {
			refill = opts?.onRefill;
			return Promise.resolve([makeKitsuEpisode(6)]);
		});
		const fillThumbnail = vi.fn<NonNullable<ContinueRowReadyDeps['fillThumbnail']>>();
		makeContinueRowReadyHandler({ ...spy.deps, fillThumbnail })('hist-u', makeMatch('k-u', 12), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		refill?.([makeKitsuEpisode(6)]);
		expect(fillThumbnail).not.toHaveBeenCalled();
	});

	it('leaves a card that moved on to another episode alone', async () => {
		const entry = makeEntry('hist-s', '5', 'Show S');
		const refills: ((eps: KitsuEpisode[]) => void)[] = [];
		const spy = makeSpy([entry], (_id, _page, opts) => {
			if (opts?.onRefill) refills.push(opts.onRefill);
			return Promise.resolve([makeKitsuEpisode(6), makeKitsuEpisode(7)]);
		});
		const fillThumbnail = vi.fn<NonNullable<ContinueRowReadyDeps['fillThumbnail']>>();
		const handle = makeContinueRowReadyHandler({ ...spy.deps, fillThumbnail });
		handle('hist-s', makeMatch('k-s', 12), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		// The row moves on: the watched episode is now 6, so the card
		// shows 7.
		spy.deps.historyById.set('hist-s', makeEntry('hist-s', '6', 'Show S'));
		handle('hist-s', makeMatch('k-s', 12), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));

		refills[0]([
			episodeAnswer({ ...makeKitsuEpisode(6), thumbnail: { original: 'https://x/6.jpg' } })
		]);
		expect(spy.calls.setEpisode).toHaveLength(2);
		expect(fillThumbnail).not.toHaveBeenCalled();
	});

	it('passes the page signal along, so a closed page fetches nothing more', async () => {
		const entry = makeEntry('hist-t', '5', 'Show T');
		const page = new AbortController();
		let signal: AbortSignal | undefined;
		const spy = makeSpy([entry], (_id, _page, opts) => {
			signal = opts?.signal;
			return Promise.resolve([]);
		});
		makeContinueRowReadyHandler({ ...spy.deps, signal: page.signal })(
			'hist-t',
			makeMatch('k-t', 12),
			12
		);
		await vi.waitFor(() => expect(signal).toBe(page.signal));
	});
});

describe('makeContinueRowReadyHandler — an airing show', () => {
	// What the show page's Continue reads for the same show: five
	// episodes out of twelve announced, the next one scheduled.
	const FIVE_OUT: AiringStatus = {
		aired: 5,
		next_episode: 6,
		next_airing_at: 1_900_000_000,
		upcoming: []
	};

	it('stops at the aired count when no source count is known', async () => {
		// Watched 5 of the 5 aired: the show page offers Replay of 5,
		// not episode 6, which has not aired.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => FIVE_OUT });
		handle('hist-a', makeMatch('k-a', 12), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(5)]]);
	});

	it('caps a source count past the aired count as well, as the show page does', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => FIVE_OUT });
		handle('hist-a', makeMatch('k-a', 12), 7);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(5)]]);
	});

	it('stops at the aired count a cap raised past held episodes reaches', async () => {
		// With the video sources on, the card's count reaches on through
		// the episodes a check holds back, here to 8; only 5 have aired,
		// so the backend is asked at 5 and the card replays 5.
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]));
		const steps = vi.fn(askFakeSteps);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps,
			stepsCap: (_id, cap) => (cap === 5 ? 8 : cap),
			airingFor: () => FIVE_OUT
		});
		handle('hist-a', makeMatch('k-a', 12), 5);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(steps).toHaveBeenCalledWith([expect.objectContaining({ cap: 5 })]);
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(5)]]);
	});

	it('asks about the show the row matched', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const asked: string[] = [];
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5)]));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: (id) => {
				asked.push(id);
				return FIVE_OUT;
			}
		});
		handle('hist-a', makeMatch('k-a', 12), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(asked).toContain('k-a');
	});

	it('goes on past an unknown aired count, which gates nothing', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => null });
		handle('hist-a', makeMatch('k-a', 12), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(6)]]);
	});

	it('hands each episode page it read to the aired floor, under the show it is of', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const page = [makeKitsuEpisode(5), makeKitsuEpisode(6)];
		const noted: [string, KitsuEpisode[]][] = [];
		const spy = makeSpy([entry], () => Promise.resolve(page));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => FIVE_OUT,
			notePage: (id, eps) => noted.push([id, eps])
		});
		handle('hist-a', makeMatch('k-a', 12), null);
		await vi.waitFor(() => expect(noted).toHaveLength(1));
		expect(noted).toEqual([['k-a', page]]);
	});
});

describe('makeContinueRowReadyHandler — retarget, when what the cap reads changed', () => {
	it('reads nothing again while the card still offers the same episode', async () => {
		const entry = makeEntry('hist-a', '3', 'Show A');
		let airing: AiringStatus | null = null;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(4)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => airing });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		// Five out: episode 4 is still the one to go on to.
		airing = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
		handle.retarget('hist-a', match, null);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('reads the episode the card offers now when the cap moved it', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		let airing: AiringStatus | null = null;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => airing });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode[0]).toEqual(['hist-a', makeKitsuEpisode(6)]);
		airing = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
		handle.retarget('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));
		expect(spy.calls.setEpisode[1]).toEqual(['hist-a', makeKitsuEpisode(5)]);
	});

	it('shares a read still out for the same episode', async () => {
		const entry = makeEntry('hist-a', '3', 'Show A');
		let release!: (eps: KitsuEpisode[]) => void;
		const spy = makeSpy(
			[entry],
			() =>
				new Promise<KitsuEpisode[]>((r) => {
					release = r;
				})
		);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => null });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		handle.retarget('hist-a', match, null);
		// Both asks answered while the first read is still out.
		await flush();
		release([makeKitsuEpisode(4)]);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('reads again for a card whose last read failed', async () => {
		const entry = makeEntry('hist-a', '3', 'Show A');
		let fail = true;
		const spy = makeSpy([entry], () =>
			fail ? Promise.reject(new Error('down')) : Promise.resolve([makeKitsuEpisode(4)])
		);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => null });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		fail = false;
		handle.retarget('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));
		expect(spy.calls.setEpisode[1]).toEqual(['hist-a', makeKitsuEpisode(4)]);
	});

	it('does nothing for a row gone from the history since it was placed', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		let airing: AiringStatus | null = null;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => airing });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		spy.deps.historyById.delete('hist-a');
		airing = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
		handle.retarget('hist-a', match, null);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('does nothing for a row it never placed', async () => {
		const entry = makeEntry('hist-a', '3', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(4)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => null });
		handle.retarget('hist-a', makeMatch('k-a', 12), null);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		expect(spy.calls.setMatch).toEqual([]);
	});
});

describe('makeContinueRowReadyHandler — a card waiting for its show', () => {
	it('reads nothing while the card waits, and writes its match', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, held: () => true });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.calls.setMatch).toEqual([['hist-a', match]]);
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
	});

	it('reads the episode once the wait is over and the card is retargeted', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		let held = true;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5)]));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			held: () => held,
			airingFor: () => ({ aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] })
		});
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		held = false;
		handle.retarget('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(5)]]);
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('leaves a card still waiting alone on retarget', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, held: () => true });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		handle.retarget('hist-a', match, null);
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
	});
});

describe('makeContinueRowReadyHandler — a card waiting for its check', () => {
	// A card names no episode until its check lands, and asks nothing
	// before then: an answer to a question asked with the show's count
	// can name another episode than the one asked with the source's.
	it('asks nothing while its check is out, and writes its match and count', async () => {
		const entry = makeEntry('hist-a', '10', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(11)]));
		const steps = vi.fn(askFakeSteps);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps, checked: () => false });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		handle('hist-a', match, 10);
		handle.retarget('hist-a', match, 10);
		await flush();
		expect(steps).not.toHaveBeenCalled();
		expect(spy.fetchKitsuEpisodes).not.toHaveBeenCalled();
		expect(spy.calls.setMatch).toEqual([
			['hist-a', match],
			['hist-a', match]
		]);
		expect(spy.calls.setPlayableCount).toEqual([['hist-a', 10]]);
	});

	it('asks with the checked count once the check lands and the card is retargeted', async () => {
		const entry = makeEntry('hist-a', '10', 'Show A');
		let checked = false;
		const spy = makeSpy([entry], () =>
			Promise.resolve([makeKitsuEpisode(10), makeKitsuEpisode(11)])
		);
		const steps = vi.fn(askFakeSteps);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps, checked: () => checked });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		handle('hist-a', match, 10);
		checked = true;
		handle.retarget('hist-a', match, 10);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(steps.mock.calls.map(([asks]) => asks.map((a) => a.cap))).toEqual([[10]]);
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(10)]]);
	});

	it("asks with the show's count once a check that found none lands", async () => {
		const entry = makeEntry('hist-a', '10', 'Show A');
		let checked = false;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(11)]));
		const steps = vi.fn(askFakeSteps);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, steps, checked: () => checked });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, null);
		checked = true;
		handle.retarget('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(steps.mock.calls.map(([asks]) => asks.map((a) => a.cap))).toEqual([[12]]);
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(11)]]);
	});
});

describe('makeContinueRowReadyHandler — retarget writes nothing of its own', () => {
	it('moves the card without writing its match or count again', async () => {
		// A rewrite of either is a new value to the page, which reads
		// the Continue rail again for it.
		const entry = makeEntry('hist-a', '5', 'Show A');
		let airing: AiringStatus | null = null;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5), makeKitsuEpisode(6)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => airing });
		const match = makeMatch('k-a', 12);
		handle('hist-a', match, 7);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		airing = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
		handle.retarget('hist-a', match, 7);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));
		expect(spy.calls.setMatch).toHaveLength(1);
		expect(spy.calls.setPlayableCount).toHaveLength(1);
	});
});

describe('makeContinueRowReadyHandler — the floor past a page boundary', () => {
	const TWENTY_OUT: AiringStatus = {
		aired: 20,
		next_episode: 21,
		next_airing_at: null,
		upcoming: []
	};

	it('reads the page after the aired count too when the count stops the card at a page end', async () => {
		// Watched 20 of 20 the schedule says are out: the card offers 20
		// again, from page 1, but whether 21 is dated as out is on page 2
		// — the page the show page reads to show it.
		const entry = makeEntry('hist-a', '20', 'Show A');
		const pages: Record<number, KitsuEpisode[]> = {
			1: [makeKitsuEpisode(20)],
			2: [makeKitsuEpisode(21)]
		};
		const noted: [string, KitsuEpisode[]][] = [];
		const spy = makeSpy([entry], (_id, page) => Promise.resolve(pages[page] ?? []));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => TWENTY_OUT,
			notePage: (id, eps) => noted.push([id, eps])
		});
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(noted).toHaveLength(2));
		expect(spy.fetchKitsuEpisodes.mock.calls.map((c) => c[1]).sort()).toEqual([1, 2]);
		expect(noted).toContainEqual(['k-a', pages[2]]);
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(20)]]);
	});

	it('shows the card when the page after the aired count cannot be read', async () => {
		const entry = makeEntry('hist-a', '20', 'Show A');
		const noted: string[] = [];
		const spy = makeSpy([entry], (_id, page) =>
			page === 2 ? Promise.reject(new Error('down')) : Promise.resolve([makeKitsuEpisode(20)])
		);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => TWENTY_OUT,
			notePage: (id) => noted.push(id)
		});
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(2));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(20)]]);
		// Only the card's own page was noted.
		expect(noted).toEqual(['k-a']);
	});

	it('reads one page when the aired count does not stop the card', async () => {
		const entry = makeEntry('hist-a', '3', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(4)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => TWENTY_OUT });
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('reads one page when the episode after the aired count is on the same page', async () => {
		const entry = makeEntry('hist-a', '5', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(5)]));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => ({ ...TWENTY_OUT, aired: 5 })
		});
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});
});

describe('makeContinueRowReadyHandler — a season the database numbers on from the one before', () => {
	const TWENTY_OUT: AiringStatus = {
		aired: 20,
		next_episode: 21,
		next_airing_at: null,
		upcoming: []
	};
	/** Kitsu's rows `a` to `b`, numbered within their season from
	 *  `a - on`: a list numbered on `on` past its season's start. */
	const from = (a: number, b: number, on = 0) =>
		Array.from({ length: b - a + 1 }, (_, i) => makeKitsuEpisode(a + i, a + i - on));

	it("names the card's episode by its number within the season, and hands the floor its page with the count it is read against", async () => {
		// 13 to 25 for 13 announced: Kitsu's 13 is the season's first, its
		// 25 the season's thirteenth. The floor reads the page against the
		// count ($lib/history/continue-airing.svelte), and takes none of it.
		const entry = makeEntry('hist-a', '12', 'Show A');
		const told: string[] = [];
		const spy = makeSpy([entry], (_id, page) =>
			Promise.resolve(page === 1 ? from(13, 25, 12) : [])
		);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			noteCount: (id, cap) => told.push(`${id} count ${cap}`),
			notePage: (id, _eps, page) => told.push(`${id} page ${page}`)
		});
		handle('hist-a', makeMatch('k-a', 13), 13);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(25, 13)]]);
		expect(told).toEqual(['k-a count 13', 'k-a page 1']);
	});

	it('hands the floor a later page of it, read for the floor, with its place in the list', async () => {
		// 24 announced, numbered on from 25; the card stops at the 20 out.
		const entry = makeEntry('hist-a', '20', 'Show A');
		const pages: Record<number, KitsuEpisode[]> = { 1: from(25, 44, 24), 2: from(45, 48, 24) };
		const noted: [string, number][] = [];
		const counts: (number | null)[] = [];
		const spy = makeSpy([entry], (_id, page) => Promise.resolve(pages[page] ?? []));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => TWENTY_OUT,
			noteCount: (_id, cap) => counts.push(cap),
			notePage: (id, _eps, page) => noted.push([id, page])
		});
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(noted).toHaveLength(2));
		expect(noted.sort()).toEqual([
			['k-a', 1],
			['k-a', 2]
		]);
		expect(counts).toEqual([24]);
	});

	it('reads its rows against the count the show page draws with, as the show page does', async () => {
		// Twenty-four announced, six out, listed 13 to 36: starting before
		// the count, the show page reads it by number, a list that leaves
		// out its first twelve. So does the card, whose own count is the 6
		// out.
		const SIX_OUT: AiringStatus = { aired: 6, next_episode: 7, next_airing_at: null, upcoming: [] };
		const entry = makeEntry('hist-a', '6', 'Show A');
		const noted: string[] = [];
		const spy = makeSpy([entry], (_id, page) =>
			Promise.resolve(page === 1 ? from(13, 32, 12) : [])
		);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => SIX_OUT,
			notePage: (id) => noted.push(id)
		});
		handle('hist-a', makeMatch('k-a', 24), 6);
		await vi.waitFor(() => expect(noted).toEqual(['k-a']));
	});

	it('notes a later page of a list numbered from 1 without reading another', async () => {
		const entry = makeEntry('hist-a', '20', 'Show A');
		const pages: Record<number, KitsuEpisode[]> = { 1: from(1, 20), 2: from(21, 24) };
		const noted: [string, KitsuEpisode[]][] = [];
		const spy = makeSpy([entry], (_id, page) => Promise.resolve(pages[page] ?? []));
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			airingFor: () => TWENTY_OUT,
			notePage: (id, eps) => noted.push([id, eps])
		});
		handle('hist-a', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(noted).toHaveLength(2));
		expect(spy.fetchKitsuEpisodes.mock.calls.map((c) => c[1]).sort()).toEqual([1, 2]);
	});
});

describe('makeContinueRowReadyHandler — the floor page, whatever the episode read did', () => {
	const out = (n: number): AiringStatus => ({
		aired: n,
		next_episode: n + 1,
		next_airing_at: null,
		upcoming: []
	});
	const pagesAsked = (spy: ReturnType<typeof makeSpy>) =>
		spy.fetchKitsuEpisodes.mock.calls.map((c) => c[1]);

	it('reads it when the probe makes the card stopped without moving it', async () => {
		// First fire: the source counts 20 and 20 aired — the card is at
		// the show's end, nothing after it. The probe then counts 24: the
		// aired count now stops it, on the same episode.
		const entry = makeEntry('hist-a', '20', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(20)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => out(20) });
		const match = makeMatch('k-a', 24);
		handle('hist-a', match, 20);
		handle('hist-a', match, 24);
		await vi.waitFor(() => expect(pagesAsked(spy)).toContain(2));
		expect(pagesAsked(spy).filter((p) => p === 1)).toHaveLength(1);
	});

	it('reads it when a retarget makes the card stopped without moving it', async () => {
		const entry = makeEntry('hist-a', '20', 'Show A');
		let airing: AiringStatus | null = null;
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(20)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => airing });
		const match = makeMatch('k-a', 20);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		// The anime database announces 24 and the schedule says 20 aired.
		const announced = makeMatch('k-a', 24);
		airing = out(20);
		handle.retarget('hist-a', announced, null);
		await vi.waitFor(() => expect(pagesAsked(spy)).toContain(2));
		expect(spy.calls.setEpisode).toHaveLength(1);
	});

	it('reads it once for every card of the show', async () => {
		const a = makeEntry('hist-a', '20', 'Show A');
		const b = makeEntry('hist-b', '20', 'Show A');
		const spy = makeSpy([a, b], () => Promise.resolve([makeKitsuEpisode(20)]));
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => out(20) });
		handle('hist-a', makeMatch('k-a', 24), null);
		handle('hist-b', makeMatch('k-a', 24), null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));
		await new Promise((r) => setTimeout(r, 0));
		expect(pagesAsked(spy).filter((p) => p === 2)).toHaveLength(1);
	});

	it('reads it again after a failed read', async () => {
		const entry = makeEntry('hist-a', '20', 'Show A');
		let failing = true;
		const spy = makeSpy([entry], (_id, page) =>
			page === 2 && failing
				? Promise.reject(new Error('down'))
				: Promise.resolve([makeKitsuEpisode(20)])
		);
		const handle = makeContinueRowReadyHandler({ ...spy.deps, airingFor: () => out(20) });
		const match = makeMatch('k-a', 24);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(pagesAsked(spy).filter((p) => p === 2)).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		failing = false;
		handle.retarget('hist-a', match, null);
		await vi.waitFor(() => expect(pagesAsked(spy).filter((p) => p === 2)).toHaveLength(2));
	});
});

describe('makeContinueRowReadyHandler — a row matched to another show', () => {
	it("takes nothing of the former show's episode read, out or settled, once the row names another", async () => {
		for (const settled of [false, true]) {
			const entry = makeEntry('h1', '5', 'Show');
			// The former show's episode page, held until `land`.
			let land!: () => void;
			const spy = makeSpy([entry], (kitsuId) =>
				kitsuId === 'k1'
					? new Promise<KitsuEpisode[]>((r) => (land = () => r([makeKitsuEpisode(6)])))
					: new Promise<KitsuEpisode[]>(() => {})
			);
			const forgot: string[] = [];
			const checked = new Set(['h1']);
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				forgetEpisode: (id) => forgot.push(id),
				checked: (row) => checked.has(row)
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalled());
			if (settled) {
				land();
				await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
			}
			// Linked to k2: its card waits for k2's check, reading nothing.
			checked.delete('h1');
			handle('h1', makeMatch('k2', 24), null);
			if (!settled) land();
			await new Promise((r) => setTimeout(r, 0));
			expect(spy.calls.setEpisode, `settled: ${settled}`).toHaveLength(settled ? 1 : 0);
			expect(forgot, `settled: ${settled}`).toEqual(['h1']);
		}
	});

	it("keeps the card's episode read for a fire of the same show", async () => {
		const entry = makeEntry('h1', '5', 'Show');
		const spy = makeSpy([entry], () => Promise.resolve([makeKitsuEpisode(6)]));
		const forgot: string[] = [];
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			forgetEpisode: (id) => forgot.push(id)
		});
		handle('h1', makeMatch('k1', 24), 12);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		handle('h1', makeMatch('k1', 24), 12);
		await new Promise((r) => setTimeout(r, 0));
		expect(forgot).toEqual([]);
	});
});

describe("makeContinueRowReadyHandler — the rows' failed asks, asked again", () => {
	it('asks every failed row again in one request on each pause', async () => {
		vi.useFakeTimers();
		try {
			const a = makeEntry('h1', '5', 'Show A');
			const b = makeEntry('h2', '2', 'Show B');
			const spy = makeSpy([a, b], () =>
				Promise.resolve([makeKitsuEpisode(6), makeKitsuEpisode(3)])
			);
			let failing = true;
			const requests: number[] = [];
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					requests.push(asks.length);
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			handle('h2', makeMatch('k2', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			expect(requests).toEqual([1, 1]);
			// Still failing at the first pause: both asked, together.
			await vi.advanceTimersByTimeAsync(5_000);
			expect(requests).toEqual([1, 1, 2]);
			failing = false;
			await vi.advanceTimersByTimeAsync(15_000);
			expect(requests).toEqual([1, 1, 2, 2]);
			expect(spy.calls.setEpisode.map(([id]) => id).sort()).toEqual(['h1', 'h2']);
			// Answered: nothing more is asked.
			await vi.advanceTimersByTimeAsync(300_000);
			expect(requests).toEqual([1, 1, 2, 2]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks a row that fails while others wait on a pause with them, at that pause', async () => {
		vi.useFakeTimers();
		try {
			const a = makeEntry('h1', '5', 'Show A');
			const b = makeEntry('h2', '2', 'Show B');
			const spy = makeSpy([a, b], () => Promise.resolve([makeKitsuEpisode(6)]));
			const requests: number[] = [];
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					requests.push(asks.length);
					return Promise.reject(new Error('sidecar gone'));
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(2_000);
			handle('h2', makeMatch('k2', 24), 12);
			await vi.advanceTimersByTimeAsync(3_000);
			expect(requests).toEqual([1, 1, 2]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("makeContinueRowReadyHandler — the rows' pauses, after one that asked nothing", () => {
	it('asks a row that fails later after the first pause again, when none was failing', async () => {
		vi.useFakeTimers();
		try {
			const a = makeEntry('h1', '5', 'Show A');
			const b = makeEntry('h2', '2', 'Show B');
			const spy = makeSpy([a, b], () => Promise.resolve([makeKitsuEpisode(6)]));
			const asked: [number, number][] = [];
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				steps: (asks) => {
					asked.push([Date.now(), asks.length]);
					return Promise.reject(new Error('sidecar gone'));
				},
				signal: new AbortController().signal
			});
			const start = Date.now();
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(1_000);
			// Unmatched before its pause: nothing is failing when it runs.
			handle('h1', null, null);
			await vi.advanceTimersByTimeAsync(5_000);
			expect(asked).toHaveLength(1);
			// Another row fails: asked again five seconds on.
			handle('h2', makeMatch('k2', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			const failed = Date.now();
			await vi.advanceTimersByTimeAsync(5_000);
			expect(asked.map(([t]) => t - start)).toEqual([0, failed - start, failed - start + 5_000]);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks the other rows, and goes on asking, when one row cannot be asked again', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const rows = ['h1', 'h2', 'h3'].map((id, i) => makeEntry(id, '5', `Show ${i}`));
			const spy = makeSpy(rows, () => Promise.resolve([makeKitsuEpisode(6)]));
			let failing = true;
			let broken = false;
			const requests: number[] = [];
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				// The first row's cap cannot be read once `broken`.
				stepsCap: (kitsuId, cap) => {
					if (broken && kitsuId === 'k0') throw new Error('unreadable');
					return cap;
				},
				steps: (asks) => {
					requests.push(asks.length);
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k0', 24), 12);
			handle('h2', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			broken = true;
			failing = false;
			await vi.advanceTimersByTimeAsync(5_000);
			expect(requests).toEqual([1, 1, 1]);
			// A later row is asked as ever.
			handle('h3', makeMatch('k2', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			expect(requests).toEqual([1, 1, 1, 1]);
			expect(spy.calls.setEpisode.map(([id]) => id).sort()).toEqual(['h2', 'h3']);
			// The row whose cap could not be read is asked at the next pause.
			broken = false;
			await vi.advanceTimersByTimeAsync(15_000);
			expect(requests).toEqual([1, 1, 1, 1, 1]);
			expect(spy.calls.setEpisode.map(([id]) => id).sort()).toEqual(['h1', 'h2', 'h3']);
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});
});

describe('makeContinueRowReadyHandler — a row that cannot be asked again at a pause', () => {
	it('is asked again at the next pause, and is answered once it can be asked', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const a = makeEntry('h1', '5', 'Show A');
			const spy = makeSpy([a], () => Promise.resolve([makeKitsuEpisode(6)]));
			let failing = true;
			// Its audio cannot be read once, at the first pause.
			let unreadable = false;
			const requests: number[] = [];
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				modeOf: () => {
					if (unreadable) {
						unreadable = false;
						throw new Error('unreadable');
					}
					return null;
				},
				steps: (asks) => {
					requests.push(Date.now());
					return failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			const start = Date.now();
			handle('h1', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			unreadable = true;
			failing = false;
			await vi.advanceTimersByTimeAsync(5_000);
			expect(requests.map((t) => t - start)).toEqual([0]);
			// Not left behind: the pauses go on, and it is asked again.
			await vi.advanceTimersByTimeAsync(15_000);
			expect(requests.map((t) => t - start)).toEqual([0, 20_000]);
			expect(spy.calls.setEpisode.map(([id]) => id)).toEqual(['h1']);
			// Nor unseen.
			expect(logged).toHaveBeenCalled();
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});

	it('keeps the pauses going while the others it was asked with are answered', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const rows = ['h1', 'h2'].map((id, i) => makeEntry(id, '5', `Show ${i}`));
			const spy = makeSpy(rows, () => Promise.resolve([makeKitsuEpisode(6)]));
			let failing = true;
			let unreadable = false;
			const handle = makeContinueRowReadyHandler({
				...spy.deps,
				modeOf: (kitsuId) => {
					if (unreadable && kitsuId === 'k0') {
						unreadable = false;
						throw new Error('unreadable');
					}
					return null;
				},
				steps: (asks) => (failing ? Promise.reject(new Error('sidecar gone')) : askFakeSteps(asks)),
				signal: new AbortController().signal
			});
			handle('h1', makeMatch('k0', 24), 12);
			handle('h2', makeMatch('k1', 24), 12);
			await vi.advanceTimersByTimeAsync(0);
			unreadable = true;
			failing = false;
			await vi.advanceTimersByTimeAsync(5_000);
			expect(spy.calls.setEpisode.map(([id]) => id)).toEqual(['h2']);
			await vi.advanceTimersByTimeAsync(15_000);
			expect(spy.calls.setEpisode.map(([id]) => id).sort()).toEqual(['h1', 'h2']);
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});
});

describe('makeContinueRowReadyHandler — a count that comes or changes', () => {
	/** Kitsu's rows `a` to `b`, numbered within their season from
	 *  `a - on`. */
	const from = (a: number, b: number, on = 0) =>
		Array.from({ length: b - a + 1 }, (_, i) => makeKitsuEpisode(a + i, a + i - on));
	/** A read held until the case lets it land. */
	function heldRead() {
		let land!: (eps: KitsuEpisode[]) => void;
		const read = new Promise<KitsuEpisode[]>((r) => (land = r));
		return { read, land };
	}
	// Left part-way through 13: the card offers 13 whatever the count.
	const partWay = (_id: string, ep: number) => ep === 13;

	it('names its episode by the count as it stands when its details land', async () => {
		// Twenty-four announced, listed 13 to 36, numbered on from a season
		// of twelve. Against the 24 it reads as a list that leaves out its
		// first twelve; the source's 13, landing while the card's page is
		// out, reads it numbered on: Kitsu's 13 is the season's first.
		const entry = makeEntry('hist-a', '13', 'Show A');
		const page = heldRead();
		const spy = makeSpy([entry], () => page.read, partWay);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', 24);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1));
		handle('hist-a', match, 13);
		await flush();
		page.land(from(13, 32, 12));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await flush();
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(25, 13)]]);
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('names its episode by a count that comes while its details are out, before the ask it brings is answered', async () => {
		// The count is the card's as it asks: the page landing before the
		// backend answers where the card goes still reads it.
		const entry = makeEntry('hist-a', '13', 'Show A');
		const page = heldRead();
		const spy = makeSpy([entry], () => page.read, partWay);
		let calls = 0;
		let answer!: () => void;
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: (asks) =>
				++calls === 1
					? askFakeSteps(asks)
					: new Promise((r) => (answer = () => r(askFakeSteps(asks))))
		});
		const match = makeMatch('k-a', null);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1));
		handle('hist-a', match, 13);
		await vi.waitFor(() => expect(calls).toBe(2));
		page.land(from(13, 25, 12));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		answer();
		await flush();
		for (const [, ep] of spy.calls.setEpisode) expect(ep).toEqual(makeKitsuEpisode(25, 13));
	});

	it('names its episode by the latest count it asked with, when an earlier ask is answered first', async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const page = heldRead();
		const spy = makeSpy([entry], () => page.read, partWay);
		const answers: (() => void)[] = [];
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: (asks) =>
				answers.length === 0 && spy.fetchKitsuEpisodes.mock.calls.length === 0
					? askFakeSteps(asks)
					: new Promise((r) => answers.push(() => r(askFakeSteps(asks))))
		});
		const match = makeMatch('k-a', null);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1));
		handle('hist-a', match, 24);
		handle('hist-a', match, 13);
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		answers[0]();
		await flush();
		page.land(from(13, 25, 12));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		answers[1]();
		await flush();
		for (const [, ep] of spy.calls.setEpisode) expect(ep).toEqual(makeKitsuEpisode(25, 13));
	});

	it('names its episode by no count of the show its row was linked away from before any page was read', async () => {
		// Asked for k-old with a count of 13, the row is linked to k-new,
		// which has none, before either ask is answered: k-new's list,
		// 13 to 25, is read with no count, as with no count at all, and
		// may be numbered on: it names no row.
		const entry = makeEntry('hist-a', '13', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve(from(13, 25, 12)), partWay);
		const lands: (() => void)[] = [];
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			steps: (asks) => new Promise((r) => lands.push(() => r(askFakeSteps(asks))))
		});
		handle('hist-a', makeMatch('k-old', null), 13);
		handle('hist-a', makeMatch('k-new', null), null);
		await vi.waitFor(() => expect(lands).toHaveLength(2));
		lands[1]();
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		lands[0]();
		await flush();
		expect(spy.calls.setEpisode).toEqual([['hist-a', null]]);
	});

	it('names its episode by the first count that comes while its details are out, in one read', async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const page = heldRead();
		const spy = makeSpy([entry], () => page.read, partWay);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', null);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1));
		handle('hist-a', match, 13);
		await flush();
		page.land(from(13, 25, 12));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		await flush();
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(25, 13)]]);
		expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1);
	});

	it('names no row with no count, and keeps that when a first count comes after its details', async () => {
		// Read with no count, nothing tells whether the list, 13 to 25, is
		// numbered on, and the card names no row: Kitsu's 13 may be the
		// season's first. It is drawn: a count that comes later does not
		// change what it names.
		const entry = makeEntry('hist-a', '13', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve(from(13, 25, 12)), partWay);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', null);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		handle('hist-a', match, 13);
		handle.retarget('hist-a', match, 13);
		await new Promise((r) => setTimeout(r, 20));
		// A fire reads its page again ('a settled target is re-fetched
		// when the row fires again'); it still names no row.
		expect(spy.calls.setEpisode.length).toBeGreaterThan(0);
		for (const [, ep] of spy.calls.setEpisode) expect(ep).toBeNull();
	});

	it('keeps the episode it named when the count changes after its details', async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const spy = makeSpy([entry], () => Promise.resolve(from(13, 32, 12)), partWay);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', 24);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		handle('hist-a', match, 13);
		handle.retarget('hist-a', match, 13);
		await new Promise((r) => setTimeout(r, 20));
		// A fire reads its page again ('a settled target is re-fetched
		// when the row fires again'); what it names stays Kitsu's 13.
		expect(spy.calls.setEpisode.length).toBeGreaterThan(0);
		for (const [, ep] of spy.calls.setEpisode) expect(ep).toEqual(makeKitsuEpisode(13, 1));
	});

	it('names its episode by the count it knows when a fire hands it none while its details are out', async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const page = heldRead();
		const spy = makeSpy([entry], () => page.read, partWay);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', null);
		handle('hist-a', match, 13);
		await vi.waitFor(() => expect(spy.fetchKitsuEpisodes).toHaveBeenCalledTimes(1));
		handle('hist-a', match, null);
		await flush();
		page.land(from(13, 25, 12));
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		expect(spy.calls.setEpisode).toEqual([['hist-a', makeKitsuEpisode(25, 13)]]);
	});

	it("hands the floor the highest count a show's rows are read against, whichever row asked last", async () => {
		// Two rows of one show, counted apart (a click learned one row's
		// count): the floor's count does not turn on which row asked
		// last, so a row asked again for a floor that moved hands it the
		// same count, and nothing asks again on and on.
		const a = makeEntry('hist-a', '13', 'Show A');
		const b = makeEntry('hist-b', '13', 'Show A');
		const counts: (number | null)[] = [];
		const spy = makeSpy([a, b], () => Promise.resolve(from(13, 32, 12)), partWay);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			noteCount: (_id, cap) => counts.push(cap)
		});
		const match = makeMatch('k-a', null);
		handle('hist-a', match, 6);
		handle('hist-b', match, 24);
		handle.retarget('hist-a', match, 6);
		await vi.waitFor(() => expect(counts).toHaveLength(3));
		expect(counts).toEqual([6, 24, 24]);
	});

	it("lets go of a row's count once the row asks nothing", async () => {
		// Unmatched now (relinked, or gone), the second row's 24 no longer
		// reads the show's pages.
		const a = makeEntry('hist-a', '13', 'Show A');
		const b = makeEntry('hist-b', '13', 'Show A');
		const counts: (number | null)[] = [];
		const spy = makeSpy([a, b], () => Promise.resolve(from(13, 32, 12)), partWay);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			noteCount: (_id, cap) => counts.push(cap)
		});
		const match = makeMatch('k-a', null);
		handle('hist-a', match, 6);
		handle('hist-b', match, 24);
		handle('hist-b', null, null);
		handle.retarget('hist-a', match, 6);
		await vi.waitFor(() => expect(counts).toHaveLength(3));
		expect(counts.at(-1)).toBe(6);
	});

	it('names an episode it moves to by the count it knows when the fire hands none', async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const spy = makeSpy(
			[entry],
			() => Promise.resolve(from(13, 27, 12)),
			(_id, ep) => ep === 13 || ep === 14
		);
		const handle = makeContinueRowReadyHandler(spy.deps);
		const match = makeMatch('k-a', null);
		handle('hist-a', match, 13);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		spy.deps.historyById.set('hist-a', makeEntry('hist-a', '14', 'Show A'));
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(2));
		expect(spy.calls.setEpisode.at(-1)).toEqual(['hist-a', makeKitsuEpisode(26, 14)]);
	});

	it("hands the floor each count the card is read against, the retarget's too", async () => {
		const entry = makeEntry('hist-a', '13', 'Show A');
		const counts: (number | null)[] = [];
		const spy = makeSpy([entry], () => Promise.resolve(from(13, 32, 12)), partWay);
		const handle = makeContinueRowReadyHandler({
			...spy.deps,
			noteCount: (_id, cap) => counts.push(cap)
		});
		const match = makeMatch('k-a', 24);
		handle('hist-a', match, null);
		await vi.waitFor(() => expect(spy.calls.setEpisode).toHaveLength(1));
		handle.retarget('hist-a', match, 13);
		await vi.waitFor(() => expect(counts).toEqual([24, 13]));
	});
});
