import { describe, expect, it, vi } from 'vitest';
import { makeContinueRowReadyHandler } from './row-ready';
import type { HistoryEntry, KitsuAnimeRef, KitsuEpisode } from '$lib/api';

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
		// template's `playableCount ?? match?.episode_count` cap.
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
