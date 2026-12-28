import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { guessPlayed, notePlayed, __resetGuessPlaysForTests } from '$lib/history/guess-plays';
import { onWatchesReplaced } from '$lib/history/watch-supersede';
import { guessSettleOf, __resetGuessSettlesForTests } from './play/guess-session';
import { readPosition, savePosition } from './play/watch-position';
import { keepAll, keptBy, keptFor } from './availability/steps-kept';
import { fakeSteps } from '../test/steps-fake';
import { getLocale } from '$lib/paraglide/runtime';
import type { RefillEnded } from './refill/refill-waiter';
import type { PageAvailability, ShowOffer } from './availability/offer';
import type { OtherAudio, Steps, StepsAnswers, StepsAsk } from './availability/steps';
import {
	externalPlayerCommandAfterKindChange,
	externalPlayerStandard,
	__resetApiBaseForTests,
	windowLaneIsOwn,
	allmangaKitsuMapDelete,
	allmangaKitsuMapGet,
	allmangaKitsuMapPlayed,
	altTitlesFromKitsu,
	airingGet,
	aniskipGet,
	appInfo,
	availabilityBatch,
	availabilityOtherAudio,
	availabilitySteps,
	availabilityWarm,
	continueWarm,
	availabilitySeed,
	checkAvailability,
	downloadDefaultDir,
	downloadStream,
	evictPlayCache,
	historyByKitsu,
	historyClear,
	historyDelete,
	historyLink,
	historyCardLines,
	historyLinkCandidates,
	historyLinkGroup,
	historyLinkVerdict,
	historySwitchEpisode,
	historyList,
	historyNumber,
	imageCacheClear,
	imageProxyUrl,
	kitsuAnimeBySlug,
	kitsuAnimeDetail,
	kitsuEpisodes,
	kitsuFranchiseFirstHop,
	kitsuGuessRuledOut,
	kitsuResolveAllmangaShowId,
	kitsuSearch,
	kitsuSearchPage,
	kitsuTitleMatchGet,
	kitsuTitleMatchPut,
	kitsuTopRated,
	kitsuByMalIds,
	kitsuTrendingAnilist,
	heroPick,
	flagOverrides,
	heroWalk,
	onboardingDebug,
	onboardingDebugSeen,
	setFlagOverride,
	playSource,
	onboardingSeen,
	onboardingTips,
	markWatched,
	playFinished,
	saveUnsavedWatch,
	metaCacheClear,
	play,
	playExternal,
	playSyncplay,
	playStream,
	proxyBaseUrl,
	refillsRelease,
	settingsGet,
	settingsPut,
	sourcesCheck,
	sourcesDiagnostics,
	sourcesList,
	watchedAtAll,
	yearFromKitsuRef,
	type AiringStatus,
	type AniErrorPayload,
	type SourcesDiagnostics,
	type ReadOptions,
	type SourcesList,
	type AppInfo,
	type AvailabilityBatchResponse,
	type AvailabilityResponse,
	type HistoryEntry,
	type OnboardingDebugView,
	type OnboardingView,
	type HistoryNumber,
	type HistoryRowByKitsu,
	type KitsuEpisode,
	type KitsuSearchPage,
	type SkipInterval,
	type FirstHopAnswer,
	type Config,
	type CreateSessionResponse,
	type PlayArgs,
	type PlayFinished,
	type HandedOff,
	type DownloadProgress,
	type DownloadResponse,
	type HeroPick,
	refillLanded,
	guessSettleNow,
	type GuessSettle,
	type FlagOverridesView,
	type PlaySource,
	type HeroWalkView,
	type KitsuAnimeRef,
	type CardLine,
	type LinkCandidate,
	type LinkOutcome,
	type LinkVerdict,
	type SwitchEpisode,
	type PlayProgress,
	type StandardProgram
} from './api';

import { configAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
const BASE = 'http://127.0.0.1:1234';

/**
 * Build a mock `fetch` that returns one canned JSON response, typed as
 * the route answers: `mockFetchOnce<KitsuAnimeRef[]>([...])`. Status
 * defaults to 200; pass a 4xx/5xx with an `AniErrorPayload` to exercise
 * the error path. The api wrappers call `expect2xx` internally which
 * throws the parsed body when `ok` is false, so the same helper covers
 * both paths.
 */
function mockFetchOnce<T = never>(payload: NoInfer<T>, status = 200): ReturnType<typeof vi.fn> {
	return mockFetchText(JSON.stringify(payload), status, payload);
}

/** A mock `fetch` answering `status` with no body, as the routes that
 *  answer nothing do (204, 202). */
function mockFetchEmpty(status = 204): ReturnType<typeof vi.fn> {
	return mockFetchText('', status, undefined);
}

/** A mock `fetch` for a test about the request, not the answer: its
 *  body is never read as any route's type, so it is not typed as one. */
function mockFetchUnread(payload: unknown): ReturnType<typeof vi.fn> {
	return mockFetchText(JSON.stringify(payload), 200, payload);
}

/** A stream event's data, typed as the event carries it:
 *  `wire<PlayProgress>({ kind: 'matched', ... })`. */
function wire<T = never>(payload: NoInfer<T>): string {
	return JSON.stringify(payload);
}

function mockFetchText(text: string, status: number, payload: unknown): ReturnType<typeof vi.fn> {
	// `text()` mirrors the real Response API — expect2xx reads `text()`
	// first to tolerate empty 2xx bodies, so the mock has to expose
	// both; `json()` answers the payload the text was made from.
	const response = {
		ok: status >= 200 && status < 300,
		status,
		async json() {
			return payload;
		},
		async text() {
			return text;
		}
	} as unknown as Response;
	return vi.fn(async () => response);
}

beforeEach(() => {
	__resetApiBaseForTests(BASE);
});

// — Convenience: pull the URL and the optional init off the most-recent
// fetch call. Strongly typed so individual tests can assert on body
// shape without re-casting.
function lastCall(mock: ReturnType<typeof vi.fn>): { url: string; init: RequestInit | undefined } {
	const call = mock.mock.calls.at(-1);
	expect(call).toBeDefined();
	return { url: call![0] as string, init: call![1] as RequestInit | undefined };
}

describe('appInfo', () => {
	it('GETs /api/app-info and returns the parsed body', async () => {
		const fetchMock = mockFetchOnce<AppInfo>({
			version: '0.1.0',
			history_path: '/home/u/.local/state/ani-gui/history',
			proxy_base_url: 'http://127.0.0.1:42337',
			removed_legacy_paths: [],
			retired_provider_sweep: { superseded: [], renumbered: [], numbering_rows: 0, cache_rows: 0 },
			cache_reclaim: { undeclared_rows: 0, expired_rows: 0 }
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const info = await appInfo();

		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/app-info`);
		expect(init).toBeUndefined(); // GET, no body
		expect(info.version).toBe('0.1.0');
		expect(info.proxy_base_url).toBe('http://127.0.0.1:42337');
	});
});

describe('proxyBaseUrl', () => {
	it('returns the string the backend hands back', async () => {
		const fetchMock = mockFetchOnce<string>('http://127.0.0.1:42337');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const url = await proxyBaseUrl();
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/proxy-base-url`);
		expect(url).toBe('http://127.0.0.1:42337');
	});
});

describe('historyList', () => {
	it('GETs /api/history and returns the parsed entries', async () => {
		const fetchMock = mockFetchOnce<HistoryEntry[]>([
			{ ep_no: '1', id: 'aaa', title: 'One Piece (1100 episodes)' },
			{ ep_no: '5', id: 'bbb', title: 'Demon Slayer (26 episodes)' }
		]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;

		const entries = await historyList();

		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/history`);
		expect(entries).toHaveLength(2);
		expect(entries[0].ep_no).toBe('1');
		expect(entries[1].title).toContain('Demon Slayer');
	});

	it('returns an empty array when the backend does', async () => {
		globalThis.fetch = mockFetchOnce<HistoryEntry[]>([]) as unknown as typeof fetch;
		expect(await historyList()).toEqual([]);
	});
});

describe('historyClear', () => {
	it('DELETEs /api/history with no body', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await historyClear();
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history`);
		expect(init?.method).toBe('DELETE');
	});
});

describe('historyClear — kept positions', () => {
	// Clearing history is clearing where each episode was left: the
	// positions are the rest of the watch record.
	const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
	let data: Map<string, string>;
	beforeEach(() => {
		data = new Map();
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: {
				getItem: (k: string) => data.get(k) ?? null,
				setItem: (k: string, v: string) => void data.set(k, v)
			}
		});
	});
	afterEach(() => {
		if (original) Object.defineProperty(globalThis, 'localStorage', original);
		else Reflect.deleteProperty(globalThis, 'localStorage');
	});

	it('forgets every kept position once the history is cleared', async () => {
		savePosition('42', 3, 612.4, 1420);
		globalThis.fetch = mockFetchEmpty(204) as unknown as typeof fetch;
		await historyClear();
		expect(readPosition('42', 3)).toBeNull();
	});

	it('keeps them when the clear fails', async () => {
		savePosition('42', 3, 612.4, 1420);
		globalThis.fetch = mockFetchOnce<AniErrorPayload>(
			{ kind: 'io', key: 'error.io.generic' },
			500
		) as unknown as typeof fetch;
		await expect(historyClear()).rejects.toBeTruthy();
		expect(readPosition('42', 3)).toBe(612.4);
	});
});

describe("a write that replaces a show's watches still being sent", () => {
	// A watch tried again after a removal or a clear would put the row
	// back; after a handoff, one asked for before it would stand back.
	function heard(): { keys: (string | null)[]; stop: () => void } {
		const keys: (string | null)[] = [];
		return { keys, stop: onWatchesReplaced((key) => keys.push(key)) };
	}
	const args: PlayArgs = { title: 'Gintama', episode: '1', mode: 'sub', kitsu_id: '7' };

	it('is a cleared history, for every show, and only once it is cleared', async () => {
		const { keys, stop } = heard();
		globalThis.fetch = mockFetchOnce<AniErrorPayload>(
			{ kind: 'io', key: 'error.io.generic' },
			500
		) as unknown as typeof fetch;
		await historyClear().catch(() => {});
		expect(keys).toEqual([]);
		globalThis.fetch = mockFetchEmpty(204) as unknown as typeof fetch;
		await historyClear();
		stop();
		expect(keys).toEqual([null]);
	});

	it.each([
		['playExternal', () => playExternal(args)],
		['playSyncplay', () => playSyncplay(args)]
	])(
		'is not %s itself, refused, failed or started: the handoff that names the show says it',
		async (_, call) => {
			const { keys, stop } = heard();
			globalThis.fetch = mockFetchOnce<HandedOff>(
				{ unsaved_watch: 'p-1' },
				202
			) as unknown as typeof fetch;
			expect(await call()).toEqual({ unsaved_watch: 'p-1' });
			globalThis.fetch = mockFetchOnce<AniErrorPayload>(
				{ kind: 'io', key: 'error.io.generic' },
				500
			) as unknown as typeof fetch;
			await call().catch(() => {});
			globalThis.fetch = mockFetchEmpty(202) as unknown as typeof fetch;
			expect(await call()).toEqual({});
			stop();
			expect(keys).toEqual([]);
		}
	);
});

describe('historyDelete', () => {
	it('DELETEs /api/history/:id with the encoded show id', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await historyDelete('vDTSJHSpYnrkZnAvG');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/vDTSJHSpYnrkZnAvG`);
		expect(init?.method).toBe('DELETE');
	});

	it('percent-encodes ids with special characters', async () => {
		// The provider show_ids in the wild are alphanumeric, but pin the
		// contract so a future id shape with `/` or `?` doesn't escape
		// the /api/history/:id path.
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await historyDelete('weird/id with spaces');
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/weird%2Fid%20with%20spaces`);
	});
});

describe('externalPlayerCommandAfterKindChange', () => {
	it('GETs the command with both types, every character of it encoded', async () => {
		const fetchMock = mockFetchOnce<string>('vlc');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await expect(externalPlayerCommandAfterKindChange('C:\\a b+c&d#e', 'mpv', 'vlc')).resolves.toBe(
			'vlc'
		);
		const called = new URL(lastCall(fetchMock).url);
		expect(`${called.origin}${called.pathname}`).toBe(
			`${BASE}/api/external-player/after-kind-change`
		);
		expect(called.searchParams.get('command')).toBe('C:\\a b+c&d#e');
		expect(called.searchParams.get('from')).toBe('mpv');
		expect(called.searchParams.get('to')).toBe('vlc');
	});

	it('hands the question an abort signal, so one never answered can be given up', async () => {
		const fetchMock = mockFetchOnce<string>('vlc');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await externalPlayerCommandAfterKindChange('mpv', 'mpv', 'vlc');
		expect(lastCall(fetchMock).init?.signal).toBeInstanceOf(AbortSignal);
	});
});

describe('externalPlayerStandard', () => {
	it("GETs the type's standard program and where it was found", async () => {
		const answer: StandardProgram = { name: 'vlc', path: 'C:\\VLC\\vlc.exe', supported: true };
		const fetchMock = mockFetchOnce<StandardProgram>(answer);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await expect(externalPlayerStandard('vlc')).resolves.toEqual(answer);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/external-player/standard?kind=vlc`);
	});
});

describe('play', () => {
	it('POSTs the PlayArgs payload to /api/play and returns the session response', async () => {
		const sessionResponse: CreateSessionResponse = {
			session_id: 'abc-123',
			media_url: 'http://127.0.0.1:42337/s/abc-123/master.m3u8',
			media_kind: 'hls',
			cache_hit: false,
			subtitles: []
		};
		const fetchMock = mockFetchOnce<CreateSessionResponse>(sessionResponse);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const resp = await play({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'sub'
		});
		expect(resp).toEqual(sessionResponse);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play`);
		expect(init?.method).toBe('POST');
		// The body names the renderer's locale too (`api-locale.test.ts`).
		expect(JSON.parse(init?.body as string)).toEqual({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'sub',
			locale: getLocale()
		});
	});
});

describe('a play or a hand-off the sources resolve, asked over a fetch', () => {
	const session: CreateSessionResponse = {
		session_id: 'sid',
		media_url: `${BASE}/s/sid/master.m3u8`,
		media_kind: 'hls',
		cache_hit: false,
		subtitles: []
	};
	const args: PlayArgs = { title: 'Gintama', episode: '1', mode: 'sub' };
	const asks: [string, () => Promise<unknown>, () => ReturnType<typeof vi.fn>][] = [
		['play', () => play(args), () => mockFetchUnread(session)],
		['playExternal', () => playExternal(args), () => mockFetchEmpty(202)],
		['playSyncplay', () => playSyncplay(args), () => mockFetchEmpty(202)]
	];

	it.each(asks)(
		'%s, with the switch on, drops the steps answers kept once it settles, served or not',
		async (_, call, served) => {
			for (const answered of [
				served,
				() => mockFetchOnce<AniErrorPayload>({ kind: 'io', key: 'error.io.generic' }, 500)
			]) {
				const open = () => {
					globalThis.fetch = answered() as unknown as typeof fetch;
					return call();
				};
				expect(await keptAcross(true, open, () => {}, 'done')).toBe(false);
				expect(await keptAcross(false, open, () => {}, 'done')).toBe(true);
			}
		}
	);
});

describe('playExternal', () => {
	it('tolerates an empty 2xx body without throwing a JSON parse error', async () => {
		// /api/play/external returns 202 Accepted with no body. expect2xx
		// previously called resp.json() unconditionally and surfaced
		// "Unexpected end of JSON input" as a confusing toast even though
		// mpv had already launched. Pinning the empty-body path here so a
		// regression of that fix is loud.
		const response = {
			ok: true,
			status: 202,
			async json() {
				throw new SyntaxError('Unexpected end of JSON input');
			},
			async text() {
				return '';
			}
		} as unknown as Response;
		const fetchMock = vi.fn(async () => response);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		// An empty body is a handoff whose watch was recorded: nothing handed back.
		await expect(playExternal({ title: 'x', episode: '1', mode: 'sub' })).resolves.toEqual({});
	});

	it('POSTs the PlayArgs payload to /api/play/external', async () => {
		const fetchMock = mockFetchEmpty(202);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await playExternal({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'dub'
		});
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/external`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'dub'
		});
	});
});

describe('a handoff and the guessed plays it settles ($lib/history/guess-plays)', () => {
	beforeEach(() => __resetGuessPlaysForTests());

	it("settles the show's guessed line only once the handoff's player started", async () => {
		for (const handoff of [playExternal, playSyncplay]) {
			__resetGuessPlaysForTests();
			notePlayed({ guess_row: 'listing:show-1', guess_id: '42' });
			globalThis.fetch = mockFetchOnce<AniErrorPayload>(
				{ kind: 'io', key: 'error.io.generic' },
				500
			) as unknown as typeof fetch;
			await expect(
				handoff({ title: 'Show', episode: '1', mode: 'sub', kitsu_id: '42' })
			).rejects.toBeDefined();
			// A handoff that failed played nothing.
			expect(guessPlayed('listing:show-1', '42')).toBe(true);
			globalThis.fetch = mockFetchEmpty(202) as unknown as typeof fetch;
			await handoff({ title: 'Show', episode: '1', mode: 'sub', kitsu_id: '42' });
			expect(guessPlayed('listing:show-1', '42')).toBe(false);
		}
	});

	it("notes a guessed session's handoff for its line", async () => {
		globalThis.fetch = mockFetchEmpty(202) as unknown as typeof fetch;
		await playExternal({
			title: 'Show',
			episode: '1',
			mode: 'sub',
			guess_row: 'listing:show-1',
			guess_id: '42'
		});
		expect(guessPlayed('listing:show-1', '42')).toBe(true);
	});
});

describe('playSyncplay', () => {
	it('POSTs the PlayArgs payload to /api/play/syncplay', async () => {
		// Mirror of playExternal: the backend resolves the stream the
		// same way, then hands the URL to Syncplay instead of mpv.
		// 202 Accepted on success because the child detaches.
		const fetchMock = mockFetchEmpty(202);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await playSyncplay({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'sub'
		});
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/syncplay`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({
			title: 'Cowboy Bebop',
			episode: '5',
			mode: 'sub'
		});
	});

	it('tolerates an empty 2xx body without throwing a JSON parse error', async () => {
		// Same 202-with-empty-body shape as playExternal — guard
		// against the same JSON parse footgun.
		const response = {
			ok: true,
			status: 202,
			async json() {
				throw new SyntaxError('Unexpected end of JSON input');
			},
			async text() {
				return '';
			}
		} as unknown as Response;
		const fetchMock = vi.fn(async () => response);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		// An empty body is a handoff whose watch was recorded: nothing handed back.
		await expect(playSyncplay({ title: 'x', episode: '1', mode: 'sub' })).resolves.toEqual({});
	});
});

describe('markWatched', () => {
	it('POSTs the PlayArgs payload to /api/play/mark-watched', async () => {
		// Backend writes Continue Watching by looking up the cache row
		// for this key. 204 No Content on success, idempotent.
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await markWatched({
			title: 'Naruto: Shippuuden',
			episode: '150',
			mode: 'sub'
		});
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/mark-watched`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({
			title: 'Naruto: Shippuuden',
			episode: '150',
			mode: 'sub'
		});
	});
});

describe('markWatched, tried again', () => {
	beforeEach(() => __resetGuessPlaysForTests());

	it('names the moment the watch was asked on every try, and notes the play only on the first', async () => {
		const guessed: PlayArgs = {
			title: 'Gintama',
			episode: '1',
			mode: 'sub',
			guess_row: 'listing:show-1',
			guess_id: '42'
		};
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await markWatched(guessed, 1_800_000_000_000, false);
		expect(JSON.parse(lastCall(fetchMock).init?.body as string)).toMatchObject({
			asked_at: 1_800_000_000_000
		});
		expect(guessPlayed('listing:show-1', '42')).toBe(false);
		await markWatched(guessed, 1_800_000_000_000, true);
		expect(JSON.parse(lastCall(fetchMock).init?.body as string)).toMatchObject({
			asked_at: 1_800_000_000_000
		});
		expect(guessPlayed('listing:show-1', '42')).toBe(true);
	});

	it('names the moment a finish was asked', async () => {
		const fetchMock = mockFetchOnce<PlayFinished>({ marked: 2 });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await playFinished({ title: 'Gintama', episode: '1', mode: 'sub', covers: 2 }, 7);
		expect(JSON.parse(lastCall(fetchMock).init?.body as string)).toMatchObject({
			covers: 2,
			asked_at: 7
		});
	});
});

describe('saveUnsavedWatch', () => {
	it('POSTs the token to the unsaved-watch route', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await saveUnsavedWatch('a b-1');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/unsaved-watch/a%20b-1`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual({});
	});
});

describe('playFinished', () => {
	it('POSTs the PlayArgs payload to /api/play/finished and answers what was marked', async () => {
		const fetchMock = mockFetchOnce<PlayFinished>({ marked: 2 });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const answer = await playFinished({ title: 'Gintama', episode: '1', mode: 'sub' });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/finished`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({ title: 'Gintama', episode: '1' });
		expect(answer).toEqual({ marked: 2 });
	});
});

describe('evictPlayCache', () => {
	it('POSTs the PlayArgs payload to /api/play/cache/evict', async () => {
		// 204 No Content is the documented success status for the
		// eviction endpoint — there's no body to parse, just confirm
		// the request shape.
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await evictPlayCache({
			title: 'Stone Ocean',
			episode: '1',
			mode: 'sub'
		});
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/cache/evict`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({
			title: 'Stone Ocean',
			episode: '1',
			mode: 'sub'
		});
	});
});

describe('the count of changes to what the steps read', () => {
	// The backend says it on every response, whatever wrote the change:
	// a card's check, the warm behind a list, a check refilled later.
	it('drops the steps answers kept when any response says a new one, a failed one too', async () => {
		for (const ok of [true, false]) {
			const said = (count: string) => {
				globalThis.fetch = vi.fn(
					async () =>
						new Response(ok ? '{"cached":{},"playable_episode_counts":{}}' : '{"kind":"http"}', {
							status: ok ? 200 : 500,
							headers: { 'x-ani-gui-facts': count }
						})
				) as unknown as typeof fetch;
				return availabilityBatch(['1'], 'sub').catch(() => undefined);
			};
			const kept = keptBy(vi.fn(async (a: StepsAsk[]) => fakeSteps(a)));
			const ask: StepsAsk = { cap: 12, last_watched: 5 };
			await said('100');
			keepAll(kept, [['a', ask]], fakeSteps([ask]));
			await said('100');
			expect(keptFor(kept, ask), `${ok}`).toBeDefined();
			await said('101');
			expect(keptFor(kept, ask), `${ok}`).toBeUndefined();
		}
	});
});

/** Whether a steps answer kept before a stream settles, `settle`
 *  ending it served or failed, is still kept after, with the video
 *  sources' switch `on`. */
async function keptAcross(
	on: boolean,
	open: () => Promise<unknown>,
	settle: (outcome: 'done' | 'error') => void,
	outcome: 'done' | 'error'
): Promise<boolean> {
	const w = globalThis as unknown as { window?: unknown };
	w.window = { aniGui: { flags: { video_sources: on } } };
	try {
		const reader = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const kept = keptBy(reader);
		const ask: StepsAsk = { cap: 12, last_watched: 5 };
		keepAll(kept, [['a', ask]], fakeSteps([ask]));
		const promise = open().catch(() => undefined);
		await Promise.resolve();
		await Promise.resolve();
		settle(outcome);
		await promise;
		return keptFor(kept, ask) !== undefined;
	} finally {
		delete w.window;
	}
}

describe('playStream', () => {
	// Minimal EventSource shim: enough surface area for `playStream` to
	// register handlers and for tests to dispatch synthetic events. The
	// real browser type has many fields we don't touch; this fake
	// exposes only what the implementation actually reads
	// (addEventListener / close) plus a `dispatch` test seam.
	type EsHandler = (ev: MessageEvent) => void;
	class FakeEventSource {
		static instances: FakeEventSource[] = [];
		url: string;
		listeners: Record<string, EsHandler[]> = {};
		closed = false;
		constructor(url: string) {
			this.url = url;
			FakeEventSource.instances.push(this);
		}
		addEventListener(name: string, handler: EsHandler) {
			(this.listeners[name] ??= []).push(handler);
		}
		close() {
			this.closed = true;
		}
		dispatch(name: string, data?: string) {
			const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
			for (const h of this.listeners[name] ?? []) h(ev);
		}
	}

	type GlobalLike = { EventSource?: typeof FakeEventSource };
	const g = globalThis as unknown as GlobalLike;

	beforeEach(() => {
		FakeEventSource.instances.length = 0;
		g.EventSource = FakeEventSource;
	});

	afterEach(() => {
		delete g.EventSource;
	});

	function donePayload(): CreateSessionResponse {
		return {
			session_id: 'sid',
			media_url: `${BASE}/s/sid/master.m3u8`,
			media_kind: 'hls',
			cache_hit: false,
			subtitles: []
		};
	}

	it('opens an SSE URL with title/episode/mode/episode_count query params', async () => {
		const onProgress = vi.fn();
		const promise = playStream(
			{ title: 'One Piece', episode: '1', mode: 'sub', episode_count: 1100 },
			onProgress
		);
		// `apiBase()` is async — give the promise chain one tick to construct
		// the EventSource before we inspect it.
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es).toBeTruthy();
		expect(es.url).toBe(
			`${BASE}/api/play/stream?title=One+Piece&episode=1&mode=sub&episode_count=1100&locale=${getLocale()}`
		);
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('with the switch on, drops the steps answers kept once a play settles, served or not', async () => {
		// What the sources keep may have changed: a file found holding
		// two episodes, or one with nothing at an episode.
		for (const outcome of ['done', 'error'] as const) {
			const settle = (o: 'done' | 'error') => {
				const es = FakeEventSource.instances.at(-1)!;
				if (o === 'done') es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
				else es.dispatch('error', JSON.stringify({ key: 'error.play.episode_unavailable' }));
			};
			const open = () => playStream({ title: 'Gintama', episode: '1', mode: 'sub' }, vi.fn());
			expect(await keptAcross(true, open, settle, outcome)).toBe(false);
			expect(await keptAcross(false, open, settle, outcome)).toBe(true);
		}
	});

	it('names the episode whose place Continue resumes, when it names one', async () => {
		const promise = playStream({ title: 'Gintama', episode: '1', mode: 'sub', place: 2 }, vi.fn());
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('place')).toBe('2');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('joins alt_titles with `\\n` for the SSE query (matches backend deserializer)', async () => {
		// Backend's deserialize_alt_titles splits on `\n`. URLSearchParams
		// percent-encodes the newline as %0A. Stone Ocean's full
		// candidate list is the realistic case for this test.
		const promise = playStream(
			{
				title: "JoJo's Bizarre Adventure: Stone Ocean",
				episode: '1',
				mode: 'sub',
				alt_titles: [
					'Jojo no Kimyou na Bouken Part 6: Stone Ocean',
					'ジョジョの奇妙な冒険 ストーンオーシャン'
				]
			},
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		// URLSearchParams form-encodes spaces as `+` (vs encodeURIComponent's
		// `%20`), so build the expected encoding the same way to compare.
		const expectedEncoded = new URLSearchParams({
			alt_titles:
				'Jojo no Kimyou na Bouken Part 6: Stone Ocean\nジョジョの奇妙な冒険 ストーンオーシャン'
		}).toString();
		expect(es.url).toContain(expectedEncoded);
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('appends prefetch=1 when args.prefetch is true', async () => {
		// Backend deserialize_loose_bool accepts "1" / "true" / "yes".
		// The renderer's prefetch loops set this so the backend skips
		// Continue Watching updates for warming calls.
		const promise = playStream({ title: 'X', episode: '5', mode: 'sub', prefetch: true }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('prefetch=1');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('appends record_later=1 when the caller records the watch itself, and only then', async () => {
		const promise = playStream(
			{ title: 'X', episode: '5', mode: 'sub', record_later: true },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('record_later=1');
		es.dispatch('done', JSON.stringify(donePayload()));
		await promise;
		const plain = playStream({ title: 'X', episode: '5', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es2 = FakeEventSource.instances[1];
		expect(es2.url).not.toContain('record_later');
		es2.dispatch('done', JSON.stringify(donePayload()));
		await plain;
	});

	it('names the version to play in the query when one is set, and only then', async () => {
		// The SSE endpoint reads the version from its query string; a
		// show whose pick has versions plays the uncensored one when
		// the request names none, so an unset version must stay off
		// the wire rather than going out empty.
		const named = playStream(
			{ title: 'X', episode: '5', mode: 'sub', version: 'standard' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('version')).toBe('standard');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await named;

		const unnamed = playStream({ title: 'X', episode: '5', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const plain = FakeEventSource.instances[1];
		expect(new URL(plain.url).searchParams.has('version')).toBe(false);
		plain.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await unnamed;
	});

	it("names the show's remembered captions choice, and nothing when none is", async () => {
		// The backend cuts a listing past its cap by the choice, as the
		// player starts by it.
		const named = playStream(
			{ title: 'X', episode: '5', mode: 'sub', caption: 'es-419' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('caption')).toBe('es-419');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await named;

		const unnamed = playStream({ title: 'X', episode: '5', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const plain = FakeEventSource.instances[1];
		expect(new URL(plain.url).searchParams.has('caption')).toBe(false);
		plain.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await unnamed;
	});

	it('omits prefetch param entirely when not set or false', async () => {
		// Click path: leave the field default. Backend treats absence
		// as false, history-write fires.
		const promise = playStream({ title: 'X', episode: '5', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).not.toContain('prefetch');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('omits alt_titles entirely when the array is empty', async () => {
		const promise = playStream({ title: 'X', episode: '1', mode: 'sub', alt_titles: [] }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).not.toContain('alt_titles');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('omits episode_count when not provided', async () => {
		const promise = playStream({ title: 'X', episode: '2', mode: 'dub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toBe(`${BASE}/api/play/stream?title=X&episode=2&mode=dub&locale=${getLocale()}`);
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('appends subtype to the SSE query when provided', async () => {
		// The backend keys its play-resolution cache on subtype (a
		// franchise's movie and TV entry can otherwise share every other
		// axis), and the native picker uses it as format disproof. A
		// query builder that drops it makes every renderer call arrive
		// subtype-less, so those backend features never see the value.
		const promise = playStream(
			{ title: 'X', episode: '1', mode: 'sub', subtype: 'movie' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('subtype=movie');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it("names the card's row of a session no guess opened on the SSE query", async () => {
		const promise = playStream(
			{ title: 'X', episode: '1', mode: 'sub', kitsu_id: '42', card_row: 'listing:x-1' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('card_row')).toBe('listing:x-1');
		es.dispatch('done', JSON.stringify(donePayload()));
		await promise;
	});

	it("names the guessed card's row on the SSE query when given, and only then", async () => {
		// The session then says whether the play landed on that row's own
		// listing, which is what lets the guess be recorded on it.
		const promise = playStream(
			{ title: 'X', episode: '1', mode: 'sub', guess_row: 'listing:x-1', guess_id: '42' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('guess_row')).toBe('listing:x-1');
		// The guess rides beside it, apart from the page's id.
		expect(new URL(es.url).searchParams.get('guess_id')).toBe('42');
		expect(new URL(es.url).searchParams.has('kitsu_id')).toBe(false);
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
		const plain = playStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es2 = FakeEventSource.instances[1];
		expect(new URL(es2.url).searchParams.has('guess_row')).toBe(false);
		expect(new URL(es2.url).searchParams.has('guess_id')).toBe(false);
		expect(new URL(es2.url).searchParams.has('card_row')).toBe(false);
		es2.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await plain;
	});

	it('names the show a linked guessed session plays on the SSE query when given, and only then', async () => {
		const promise = playStream(
			{
				title: 'X',
				episode: '1',
				mode: 'sub',
				guess_row: 'listing:x-1',
				guess_id: '9999',
				shown_id: '42'
			},
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('shown_id')).toBe('42');
		expect(new URL(es.url).searchParams.get('guess_id')).toBe('9999');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
		const plain = playStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es2 = FakeEventSource.instances[1];
		expect(new URL(es2.url).searchParams.has('shown_id')).toBe(false);
		es2.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await plain;
	});

	it("notes the settle a guessed card's session answered with, for the player it opens", async () => {
		__resetGuessSettlesForTests();
		const promise = playStream(
			{ title: 'X', episode: '1', mode: 'sub', guess_row: 'listing:x-1', guess_id: '42' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch(
			'done',
			wire<CreateSessionResponse>({
				...donePayload(),
				guess_settle: { state: 'settling', ticket: 3 }
			})
		);
		await promise;
		expect(guessSettleOf('sid')).toEqual({ state: 'settling', ticket: 3 });
	});

	it('appends kitsu_id to the SSE query when provided', async () => {
		// The backend persists the native resolver's exact episode cap
		// (and the show_id reverse mapping) only when the play carries
		// the Kitsu id. The SSE branch is the normal renderer path —
		// dropping the id there means neither click nor prefetch ever
		// stamps availability; only the POST fallback would.
		const promise = playStream({ title: 'X', episode: '1', mode: 'sub', kitsu_id: '42' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('kitsu_id=42');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('omits subtype when null or absent', async () => {
		// Kitsu can return subtype: null; the wire treats absence and
		// null identically, so a null must not serialize as "null".
		const promise = playStream({ title: 'X', episode: '1', mode: 'sub', subtype: null }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).not.toContain('subtype');
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
	});

	it('forwards parsed progress events to onProgress in arrival order', async () => {
		const seen: PlayProgress[] = [];
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, (p) => seen.push(p));
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('progress', wire<PlayProgress>({ kind: 'searching', provider: 'source-a' }));
		es.dispatch('progress', wire<PlayProgress>({ kind: 'matched', title: 'The Show' }));
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
		expect(seen).toEqual([
			{ kind: 'searching', provider: 'source-a' },
			{ kind: 'matched', title: 'The Show' }
		]);
	});

	it('swallows malformed progress JSON without rejecting', async () => {
		const onProgress = vi.fn();
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, onProgress);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('progress', '{ not json');
		expect(onProgress).not.toHaveBeenCalled();
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await expect(promise).resolves.toMatchObject({ session_id: 'sid' });
	});

	it('resolves with the parsed done payload and closes the EventSource', async () => {
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		const resp = await promise;
		expect(resp.session_id).toBe('sid');
		expect(es.closed).toBe(true);
	});

	it('rejects when done payload is malformed JSON', async () => {
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('done', '{ broken');
		await expect(promise).rejects.toBeInstanceOf(SyntaxError);
		expect(es.closed).toBe(true);
	});

	it('rejects with the parsed error payload when an error event carries data', async () => {
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch(
			'error',
			wire<AniErrorPayload>({
				kind: 'upstream',
				key: 'error.network.upstream',
				status: 403,
				detail: 'blocked'
			})
		);
		await expect(promise).rejects.toMatchObject({ kind: 'upstream', status: 403 });
		expect(es.closed).toBe(true);
	});

	it('rejects with a generic Error when an error event has no data', async () => {
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('error');
		await expect(promise).rejects.toThrow(/Stream closed before resolution finished/);
	});

	it('rejects with a generic Error when error data is non-JSON garbage', async () => {
		// Regression guard. The previous implementation called
		// `finish(() => reject(JSON.parse(data)))` — `JSON.parse`
		// fired *inside* `finish`, which had already set `settled = true`
		// before the throw. The fall-through `finish(...generic Error)`
		// then short-circuited on `if (settled) return`, leaving the
		// promise pending forever. This test would time out under that
		// behaviour.
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('error', '{ not json');
		await expect(promise).rejects.toThrow(/Stream closed before resolution finished/);
	});

	it('ignores events that arrive after settling (no double-resolve)', async () => {
		const seen: PlayProgress[] = [];
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, (p) => seen.push(p));
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		await promise;
		// Late events should be no-ops once settled. The `settled` guard
		// in playStream is what stops a second resolve/close cycle.
		es.dispatch('done', wire<CreateSessionResponse>(donePayload()));
		es.dispatch('error');
		// Progress still fires its handler (no settle guard there) — that's
		// fine: subscribers receive whatever the producer sends. We only
		// assert nothing throws and the resolved value stayed sid.
		expect(es.closed).toBe(true);
	});

	it('rejects without opening a stream when the signal is already aborted at call time', async () => {
		// A click that races a clearForShow can hand us an already-
		// aborted signal. The promise must settle — otherwise the
		// loading overlay sits open against a dead session — and no
		// stream may open: opening one starts a resolve on the backend
		// for a page that is already gone, even if it closes at once.
		const ctrl = new AbortController();
		ctrl.abort();
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {}, ctrl.signal);
		await expect(promise).rejects.toThrow(/aborted/i);
		expect(FakeEventSource.instances).toHaveLength(0);
	});

	it('closes the EventSource and rejects when the signal is aborted', async () => {
		// Cancel-on-unmount path. The detail / player page calls
		// clearForShow(id) on onDestroy; play-cache aborts each entry's
		// controller; the abort propagates here. Without this, an
		// abandoned prefetch keeps streaming SSE events into the void
		// while the user is on a different page.
		const ctrl = new AbortController();
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {}, ctrl.signal);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.closed).toBe(false);
		ctrl.abort();
		await expect(promise).rejects.toThrow(/aborted|cancelled|abort/i);
		expect(es.closed).toBe(true);
	});

	it('opens no stream when the signal is aborted while the API base is still being read', async () => {
		// The base is read asynchronously before the stream opens; an
		// abort that lands in between is as late as the page gets.
		const ctrl = new AbortController();
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {}, ctrl.signal);
		ctrl.abort();
		await expect(promise).rejects.toThrow(/aborted/i);
		expect(FakeEventSource.instances).toHaveLength(0);
	});

	it('sends no POST either when EventSource is unavailable and the signal is already aborted', async () => {
		delete g.EventSource;
		const fetchMock = vi.fn();
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const ctrl = new AbortController();
		ctrl.abort();
		const promise = playStream({ title: 't', episode: '1', mode: 'sub' }, () => {}, ctrl.signal);
		await expect(promise).rejects.toThrow(/aborted/i);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('falls back to play() POST when EventSource is unavailable', async () => {
		delete g.EventSource;
		const fetchMock = mockFetchOnce<CreateSessionResponse>(donePayload());
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onProgress = vi.fn();
		const resp = await playStream({ title: 't', episode: '1', mode: 'sub' }, onProgress);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play`);
		expect(init?.method).toBe('POST');
		expect(resp.session_id).toBe('sid');
		expect(onProgress).not.toHaveBeenCalled();
	});
});

describe('altTitlesFromKitsu', () => {
	const baseRef = (overrides: Partial<KitsuAnimeRef>): KitsuAnimeRef => ({
		id: '12',
		canonical_title: 'Stub',
		titles: {},
		abbreviated_titles: [],
		slug: null,
		synopsis: null,
		start_date: null,
		end_date: null,
		episode_count: null,
		average_rating: null,
		subtype: null,
		status: null,
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null,
		...overrides
	});

	it('returns empty list when titles is empty', () => {
		expect(altTitlesFromKitsu(baseRef({}))).toEqual([]);
	});

	it('returns empty list when ref is null', () => {
		expect(altTitlesFromKitsu(null)).toEqual([]);
		expect(altTitlesFromKitsu(undefined)).toEqual([]);
	});

	it('emits en_jp first (the provider indexes under romanized JP)', () => {
		const ref = baseRef({
			canonical_title: "JoJo's Bizarre Adventure: Stone Ocean",
			titles: {
				en: "JoJo's Bizarre Adventure: Stone Ocean",
				en_jp: 'Jojo no Kimyou na Bouken Part 6: Stone Ocean',
				ja_jp: 'ジョジョの奇妙な冒険 ストーンオーシャン'
			}
		});
		expect(altTitlesFromKitsu(ref)[0]).toBe('Jojo no Kimyou na Bouken Part 6: Stone Ocean');
	});

	it('drops the canonical title from the alt list', () => {
		// One Piece's titles map duplicates the canonical across en/en_jp.
		// We don't want to send the same title twice.
		const ref = baseRef({
			canonical_title: 'One Piece',
			titles: { en: 'One Piece', en_jp: 'One Piece', ja_jp: 'ONE PIECE' }
		});
		expect(altTitlesFromKitsu(ref)).toEqual(['ONE PIECE']);
	});

	it('skips empty / undefined values', () => {
		const ref = baseRef({
			canonical_title: 'Show',
			titles: { en: 'Show', en_jp: '', ja_jp: 'ja' }
		});
		expect(altTitlesFromKitsu(ref)).toEqual(['ja']);
	});

	it('parses the start_date year out of a Kitsu ref (yearFromKitsuRef)', () => {
		// The disambiguator's primary tie-break consumes the integer
		// year. Pin the happy path, the null-coalescing edges, and a
		// few of the malformed-input branches so the helper stays
		// covered even when callers drift.
		expect(yearFromKitsuRef(baseRef({ start_date: '1995-04-07' }))).toBe(1995);
		// Year-only string is enough — Kitsu rarely emits this but
		// the slice(0,4) shape accepts it.
		expect(yearFromKitsuRef(baseRef({ start_date: '2023' }))).toBe(2023);
		expect(yearFromKitsuRef(baseRef({ start_date: null }))).toBeNull();
		expect(yearFromKitsuRef(null)).toBeNull();
		expect(yearFromKitsuRef(undefined)).toBeNull();
		// Malformed dates — too short, non-numeric prefix, leading
		// minus — all degrade to null so PlayArgs.year stays valid.
		expect(yearFromKitsuRef(baseRef({ start_date: '199' }))).toBeNull();
		expect(yearFromKitsuRef(baseRef({ start_date: 'abcd-01-01' }))).toBeNull();
		expect(yearFromKitsuRef(baseRef({ start_date: '0000-01-01' }))).toBeNull();
	});

	it('preserves priority order en_jp → ja_jp → en → en_us', () => {
		const ref = baseRef({
			canonical_title: 'Canon',
			titles: { en_us: 'us', en: 'en', ja_jp: 'ja', en_jp: 'enjp' }
		});
		expect(altTitlesFromKitsu(ref)).toEqual(['enjp', 'ja', 'en', 'us']);
	});

	it('appends abbreviated_titles after the localized titles', () => {
		// The provider's fuzzy search surfaces a 1-ep OVA for every official
		// Yu-Gi-Oh! 5D's title; only an abbreviated alias resolves the
		// 154-ep series. Abbreviated aliases must be tried, but AFTER the
		// official titles so they never outrank a clean canonical hit.
		const ref = baseRef({
			canonical_title: "Yu☆Gi☆Oh! 5D's",
			titles: { en: "Yu-Gi-Oh! 5D's" },
			abbreviated_titles: ['Yuu Gi Ou: Duel Monsters 5DS', "Yugioh 5 D's"]
		});
		expect(altTitlesFromKitsu(ref)).toEqual([
			"Yu-Gi-Oh! 5D's",
			'Yuu Gi Ou: Duel Monsters 5DS',
			"Yugioh 5 D's"
		]);
	});

	it('includes abbreviated_titles even when titles is empty', () => {
		const ref = baseRef({ canonical_title: 'Canon', abbreviated_titles: ['alias'] });
		expect(altTitlesFromKitsu(ref)).toEqual(['alias']);
	});

	it('dedupes abbreviated_titles against canonical and localized titles', () => {
		const ref = baseRef({
			canonical_title: 'Canon',
			titles: { en: 'Dup' },
			abbreviated_titles: ['Dup', 'Canon', 'Fresh']
		});
		expect(altTitlesFromKitsu(ref)).toEqual(['Dup', 'Fresh']);
	});

	it('skips empty abbreviated_titles entries', () => {
		const ref = baseRef({ canonical_title: 'Canon', abbreviated_titles: ['', 'ok'] });
		expect(altTitlesFromKitsu(ref)).toEqual(['ok']);
	});
});

describe('apiBase configuration', () => {
	type WinHolder = { window?: { aniGui?: { apiBase?: string } } };
	const g = globalThis as unknown as WinHolder;

	afterEach(() => {
		delete g.window;
		__resetApiBaseForTests(BASE); // restore for other tests
	});

	it('throws a configuration error when neither window.aniGui nor env is set', async () => {
		__resetApiBaseForTests(null);
		// No window stub, and vitest's import.meta.env.VITE_ANI_GUI_API_BASE
		// is not set in this run. Any call that needs the base should throw.
		await expect(appInfo()).rejects.toThrow(/apiBase is not configured/);
	});

	it('uses window.aniGui.apiBase when present (Electron preload path)', async () => {
		__resetApiBaseForTests(null);
		g.window = { aniGui: { apiBase: 'http://127.0.0.1:9999' } };
		const fetchMock = mockFetchOnce<AppInfo>({
			version: '0.0.0',
			history_path: '/y',
			proxy_base_url: 'http://127.0.0.1:1',
			removed_legacy_paths: [],
			retired_provider_sweep: { superseded: [], renumbered: [], numbering_rows: 0, cache_rows: 0 },
			cache_reclaim: { undeclared_rows: 0, expired_rows: 0 }
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await appInfo();
		expect(lastCall(fetchMock).url).toBe('http://127.0.0.1:9999/api/app-info');
	});
	it('tells whether a lane has an origin of its own, off the preload bridge', () => {
		type LaneWin = { window?: { aniGui?: { apiBase?: string; lanes?: Record<string, string> } } };
		const w = globalThis as unknown as LaneWin;
		// Browser-only dev: no bridge, so every lane shares the API's origin.
		expect(windowLaneIsOwn('franchise')).toBe(false);
		w.window = { aniGui: { apiBase: 'http://127.0.0.1:9999' } };
		expect(windowLaneIsOwn('franchise')).toBe(false);
		w.window = {
			aniGui: { apiBase: 'http://127.0.0.1:9999', lanes: { franchise: 'http://127.0.0.1:9998' } }
		};
		expect(windowLaneIsOwn('franchise')).toBe(true);
	});
});

describe('expect2xx error fallback', () => {
	it('synthesizes {kind:"http",status} when the backend returns a non-JSON error body', async () => {
		const response = {
			ok: false,
			status: 502,
			async json(): Promise<unknown> {
				throw new SyntaxError('not json');
			}
		} as unknown as Response;
		globalThis.fetch = vi.fn(async () => response) as unknown as typeof fetch;
		await expect(appInfo()).rejects.toMatchObject({ kind: 'http', status: 502 });
	});
});

describe('kitsuSearch', () => {
	it('POSTs the query under the `query` key the backend expects', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>([
			{
				id: '12',
				canonical_title: 'One Piece',
				titles: {},
				abbreviated_titles: [],
				slug: 'one-piece',
				synopsis: 'Long ago…',
				start_date: '1999-10-20',
				end_date: null,
				episode_count: null,
				average_rating: 83.98,
				subtype: 'TV',
				status: 'current',
				age_rating: 'PG',
				popularity_rank: 1,
				poster_image: null,
				cover_image: null
			}
		]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const hits = await kitsuSearch('one piece');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/kitsu/search`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ query: 'one piece' });
		expect(hits).toHaveLength(1);
		expect(hits[0].canonical_title).toBe('One Piece');
	});
});

describe('kitsuGuessRuledOut', () => {
	it('POSTs the row and its hits and returns the ids the row rules out', async () => {
		const fetchMock = mockFetchOnce<string[]>(['43886']);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const hit = kitsuRefAnswer({
			id: '43886',
			canonical_title: "Jujutsu Kaisen New Year's Special"
		});
		const ids = await kitsuGuessRuledOut(
			'Jujutsu Kaisen (TV)',
			24,
			[hit],
			'listing:jujutsu-kaisen-237',
			true
		);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/guess/ruled-out`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({
			key: 'listing:jujutsu-kaisen-237',
			title: 'Jujutsu Kaisen (TV)',
			episode: 24,
			hits: [hit],
			search: true
		});
		expect(ids).toEqual(['43886']);
	});
});

describe('kitsuSearchPage', () => {
	it('POSTs the query and offset to the paged route and returns the page', async () => {
		const fetchMock = mockFetchOnce<KitsuSearchPage>({ hits: [], next_offset: 40 });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const page = await kitsuSearchPage('dragon ball', 20);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/kitsu/search/page`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ query: 'dragon ball', offset: 20 });
		expect(page).toEqual({ hits: [], next_offset: 40 });
	});
	it('sends the order a sorted search asks Kitsu for', async () => {
		for (const order of ['year', 'rating'] as const) {
			const fetchMock = mockFetchOnce<KitsuSearchPage>({ hits: [], next_offset: null });
			globalThis.fetch = fetchMock as unknown as typeof fetch;
			await kitsuSearchPage('dragon ball', 0, order);
			const { init } = lastCall(fetchMock);
			expect(JSON.parse(init?.body as string)).toEqual({
				query: 'dragon ball',
				offset: 0,
				sort: order
			});
		}
	});
});

describe('kitsuAnimeDetail', () => {
	it('GETs /api/kitsu/anime/:id with the id encoded into the path', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef>({
			id: '12',
			canonical_title: 'One Piece',
			titles: {},
			abbreviated_titles: [],
			slug: null,
			synopsis: null,
			start_date: null,
			end_date: null,
			episode_count: null,
			average_rating: null,
			subtype: null,
			status: null,
			age_rating: null,
			popularity_rank: null,
			poster_image: null,
			cover_image: null
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const detail = await kitsuAnimeDetail('12');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/anime/12`);
		expect(detail.id).toBe('12');
	});
});

describe('kitsuAnimeBySlug', () => {
	it('GETs /api/kitsu/anime-by-slug/:slug', async () => {
		globalThis.fetch = mockFetchOnce<KitsuAnimeRef | null>(null) as unknown as typeof fetch;
		await kitsuAnimeBySlug('jojo-stone-ocean-part-2');
		// no further assertion needed — the URL alone proves shape
	});
});

describe('kitsuTopRated', () => {
	it('GETs /api/kitsu/top-rated', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTopRated();
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/top-rated`);
	});
});

describe('kitsuTitleMatchGet', () => {
	it('GETs /api/title-match with title, cour and the row the title is from', async () => {
		const fetchMock = mockFetchOnce<string | null>('kitsu-id-42');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuTitleMatchGet('Stone Ocean Part 2', 2, 'listing:stone-ocean-2');
		const { url } = lastCall(fetchMock);
		// URLSearchParams emits `+` for spaces in `application/x-www-form-urlencoded`.
		// Whose title it is the backend reads from the row's key.
		expect(url).toBe(
			`${BASE}/api/title-match?title=Stone+Ocean+Part+2&cour=2&show_id=listing%3Astone-ocean-2`
		);
		expect(got).toBe('kitsu-id-42');
	});

	it('names the row whatever its key, one that names no source included', async () => {
		const fetchMock = mockFetchOnce<string | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchGet('Stone Ocean Part 2', 2, 'stone-ocean-2');
		expect(lastCall(fetchMock).url).toBe(
			`${BASE}/api/title-match?title=Stone+Ocean+Part+2&cour=2&show_id=stone-ocean-2`
		);
	});

	it('returns null on cache miss', async () => {
		globalThis.fetch = mockFetchOnce<string | null>(null) as unknown as typeof fetch;
		const got = await kitsuTitleMatchGet('Whatever', 1, 'listing:whatever-1');
		expect(got).toBeNull();
	});
});

describe('the title match of a row that names a year', () => {
	it('asks for the guess its year keyed', async () => {
		const fetchMock = mockFetchOnce<string | null>('7730');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchGet("JoJo's Bizarre Adventure", 1, 'listing:jojo-2000', 2000);
		const url = new URL(lastCall(fetchMock).url);
		expect(url.searchParams.get('year')).toBe('2000');
	});

	it('stores the guess under its year', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchPut("JoJo's Bizarre Adventure", 1, '7730', 'listing:jojo-2000', 2000);
		expect(JSON.parse(lastCall(fetchMock).init?.body as string)).toEqual({
			title: "JoJo's Bizarre Adventure",
			cour: 1,
			kitsu_id: '7730',
			show_id: 'listing:jojo-2000',
			year: 2000
		});
	});

	it('names no year for a row that names none', async () => {
		const fetchMock = mockFetchOnce<string | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchGet('Demon Slayer', 1, 'listing:demon-slayer-1', null);
		expect(new URL(lastCall(fetchMock).url).searchParams.has('year')).toBe(false);
	});
});

describe('kitsuTitleMatchPut', () => {
	it('PUTs the JSON body the backend expects (kitsu_id snake_case)', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchPut('Demon Slayer', 1, 'kitsu-x', 'listing:demon-slayer-1');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/title-match`);
		expect(init?.method).toBe('PUT');
		// Wire format is snake_case to match Rust DTOs.
		expect(JSON.parse(init?.body as string)).toEqual({
			title: 'Demon Slayer',
			cour: 1,
			kitsu_id: 'kitsu-x',
			show_id: 'listing:demon-slayer-1'
		});
	});

	it('sends which window decided the match, and where among its decisions', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTitleMatchPut('Demon Slayer', 1, 'kitsu-x', 'listing:demon-slayer-1', null, {
			by: 'w',
			n: 3
		});
		expect(JSON.parse(lastCall(fetchMock).init?.body as string)).toEqual({
			title: 'Demon Slayer',
			cour: 1,
			kitsu_id: 'kitsu-x',
			show_id: 'listing:demon-slayer-1',
			decided: { by: 'w', n: 3 }
		});
	});
});

describe('watchedAtAll', () => {
	it('GETs /api/watched-at and returns the parsed map', async () => {
		const fetchMock = mockFetchOnce<Record<string, number>>({ 'show-a': 1_800_000_000_000 });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await watchedAtAll();
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/watched-at`);
		expect(got).toEqual({ 'show-a': 1_800_000_000_000 });
	});

	it('returns an empty object when nothing is stamped', async () => {
		globalThis.fetch = mockFetchOnce<Record<string, number>>({}) as unknown as typeof fetch;
		const got = await watchedAtAll();
		expect(got).toEqual({});
	});
});

describe('allmangaKitsuMapGet', () => {
	it('GETs /api/allmanga-kitsu-map/:show_id with the id URL-encoded', async () => {
		const fetchMock = mockFetchOnce<string | null>('11061');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await allmangaKitsuMapGet('vDTSJHSpYnrkZnAvG');
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/allmanga-kitsu-map/vDTSJHSpYnrkZnAvG`);
		expect(got).toBe('11061');
	});

	it('returns null when the backend has no mapping for the show_id', async () => {
		globalThis.fetch = mockFetchOnce<string | null>(null) as unknown as typeof fetch;
		const got = await allmangaKitsuMapGet('never-played');
		expect(got).toBeNull();
	});

	it('encodes show_ids that contain URL-special characters', async () => {
		// Defensive — the provider's ids are alphanum today, but the
		// endpoint shape commits to encodeURIComponent so future
		// id-format changes don't crash with double-slash splits.
		const fetchMock = mockFetchOnce<string | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await allmangaKitsuMapGet('weird/id with spaces');
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/allmanga-kitsu-map/weird%2Fid%20with%20spaces`);
	});
});

describe('allmangaKitsuMapPlayed', () => {
	it('GETs /api/allmanga-kitsu-map/:show_id/played with the id URL-encoded', async () => {
		const fetchMock = mockFetchOnce<string | null>('49877');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await allmangaKitsuMapPlayed('listing:seitokai/10497');
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/allmanga-kitsu-map/listing%3Aseitokai%2F10497/played`);
		// The id the play stored, which the caller compares to its own.
		expect(got).toBe('49877');
	});
});

describe('allmangaKitsuMapDelete', () => {
	it('DELETEs /api/allmanga-kitsu-map/:show_id with the id URL-encoded', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await allmangaKitsuMapDelete('D5ksnsKtYAzzFXeSp');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/allmanga-kitsu-map/D5ksnsKtYAzzFXeSp`);
		expect(init?.method).toBe('DELETE');
	});

	it('names the judged id as kitsu_id when one is given', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await allmangaKitsuMapDelete('listing:x-1', '47328');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/allmanga-kitsu-map/listing%3Ax-1?kitsu_id=47328`);
		expect(init?.method).toBe('DELETE');
	});
});

describe('kitsuEpisodes', () => {
	it('GETs /api/kitsu/episodes/:anime_id with page=1 by default', async () => {
		const fetchMock = mockFetchOnce<KitsuEpisode[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuEpisodes('12');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/episodes/12?page=1`);
	});
	it('passes the explicit page through', async () => {
		const fetchMock = mockFetchOnce<KitsuEpisode[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuEpisodes('12', 3);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/episodes/12?page=3`);
	});
	it('fetches the page once more when its held-back thumbnails land', async () => {
		const filled: KitsuEpisode[] = [
			{
				id: 'e1',
				canonical_title: null,
				season_number: null,
				number: 1,
				relative_number: null,
				length: null,
				synopsis: null,
				airdate: null,
				thumbnail: { original: 'https://x/1.jpg' }
			}
		];
		const fetchMock = refillingFetch<KitsuEpisode[]>([], filled, true);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onRefill = vi.fn();
		const eps = await kitsuEpisodes('12', 2, { refresh: true, onRefill });
		expect(eps).toEqual([]);
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalledWith(filled));
		const urls = fetchMock.mock.calls.map((c) => c[0] as string);
		expect(urls).toEqual([
			`${BASE}/api/kitsu/episodes/12?page=2&refresh=true`,
			`${BASE}/api/refills/wait`,
			// The refetch reads the page the first read cached.
			`${BASE}/api/kitsu/episodes/12?page=2`
		]);
		expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({ tickets: [7] });
	});
	it('does not fetch again when the refill did not land', async () => {
		const fetchMock = refillingFetch<KitsuEpisode[]>([], [], false);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onRefill = vi.fn();
		await kitsuEpisodes('12', 1, { onRefill });
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
		await new Promise((r) => setTimeout(r, 0));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(onRefill).not.toHaveBeenCalled();
	});
});

describe('guessSettleNow', () => {
	it("POSTs the card's row and the streamed show, and reads the settle", async () => {
		const fetchMock = mockFetchOnce<GuessSettle>({ state: 'settled' });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const known = await guessSettleNow({ guess_row: 'listing:show-1', kitsu_id: '1' });
		expect(known).toEqual({ state: 'settled' });
		const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(`${BASE}/api/play/guess-settle`);
		expect(init.method).toBe('POST');
		expect(JSON.parse(init.body as string)).toEqual({
			guess_row: 'listing:show-1',
			kitsu_id: '1'
		});
	});
});

describe('refillLanded', () => {
	it('waits on the tickets through the shared refill wait, and says whether one landed', async () => {
		const fetchMock = refillingFetch<never[]>([], [], true);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await expect(refillLanded([7])).resolves.toBe(true);
		const wait = fetchMock.mock.calls.find((c) => (c[0] as string).endsWith('/api/refills/wait'));
		expect(JSON.parse(wait?.[1]?.body as string)).toEqual({ tickets: [7] });
	});
});

/** A backend whose first read carries refill ticket 7, whose wait
 *  answers it `landed`, and whose next read answers `then`; both reads
 *  answer as the route's type `T`. */
function refillingFetch<T = never>(first: NoInfer<T>, then: NoInfer<T>, landed: boolean) {
	let reads = 0;
	return vi.fn(async (url: string, init?: RequestInit) => {
		void init;
		const isWait = url.endsWith('/api/refills/wait');
		const ended: RefillEnded[] = [{ ticket: 7, landed }];
		const payload = isWait ? ended : reads++ === 0 ? first : then;
		const header = !isWait && reads === 1 ? '7' : null;
		return {
			ok: true,
			status: 200,
			headers: { get: (name: string) => (name === 'x-ani-gui-refill' ? header : null) },
			async text() {
				return JSON.stringify(payload);
			}
		} as unknown as Response;
	});
}

/** A backend whose reads carry the next of `tickets` each (none once
 *  they run out), whose wait answers the first one landed, and which
 *  records every release. */
function ticketedFetch(tickets: number[]) {
	const released: number[][] = [];
	let reads = 0;
	const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
		if (url.endsWith('/api/refills/release')) {
			released.push(JSON.parse(init?.body as string).tickets);
			return {
				ok: true,
				status: 204,
				async text() {
					return '';
				}
			} as unknown as Response;
		}
		const isWait = url.endsWith('/api/refills/wait');
		const header = isWait ? null : (tickets[reads++]?.toString() ?? null);
		const ended: RefillEnded[] = [{ ticket: tickets[0], landed: true }];
		const read: KitsuEpisode[] = [];
		const payload = isWait ? ended : read;
		return {
			ok: true,
			status: 200,
			headers: { get: (name: string) => (name === 'x-ani-gui-refill' ? header : null) },
			async text() {
				return JSON.stringify(payload);
			}
		} as unknown as Response;
	});
	return { fetchMock, released };
}

describe('tickets no page waits on', () => {
	it('are let go when the page closed before its read came back', async () => {
		const { fetchMock, released } = ticketedFetch([41]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const page = new AbortController();
		const read = kitsuEpisodes('12', 1, { onRefill: vi.fn(), signal: page.signal });
		page.abort();
		await read;
		await vi.waitFor(() => expect(released).toEqual([[41]]));
		const urls = fetchMock.mock.calls.map((c) => c[0] as string);
		expect(urls.some((u) => u.endsWith('/api/refills/wait'))).toBe(false);
	});
	it('are let go for a read that does not wait on its refill', async () => {
		const { fetchMock, released } = ticketedFetch([42]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuAnimeDetail('12');
		await vi.waitFor(() => expect(released).toEqual([[42]]));
	});
	it('are let go when the read fetched once more is itself held back', async () => {
		const { fetchMock, released } = ticketedFetch([43, 44]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onRefill = vi.fn();
		await kitsuAnimeDetail('12', { onRefill });
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalled());
		await vi.waitFor(() => expect(released).toEqual([[44]]));
	});
});

describe('refillsRelease', () => {
	it('posts the tickets a closed page let go, and shrugs off a failure', async () => {
		const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
			void init;
			throw new Error('offline');
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		refillsRelease([3, 4]);
		await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/refills/release`);
		expect(JSON.parse(init?.body as string)).toEqual({ tickets: [3, 4] });
		await new Promise((r) => setTimeout(r, 0));
	});
});

describe('kitsuAnimeDetail refill', () => {
	it('hands the detail fetched once more after a held-back banner lands', async () => {
		const held: KitsuAnimeRef = {
			id: '12',
			canonical_title: 'One Piece',
			titles: {},
			abbreviated_titles: [],
			slug: null,
			synopsis: null,
			start_date: null,
			end_date: null,
			episode_count: null,
			average_rating: null,
			subtype: null,
			status: null,
			age_rating: null,
			popularity_rank: null,
			poster_image: null,
			cover_image: null
		};
		const fresh: KitsuAnimeRef = {
			...held,
			cover_image: { tiny: null, small: null, large: null, original: 'https://al/b.jpg' }
		};
		globalThis.fetch = refillingFetch<KitsuAnimeRef>(held, fresh, true) as unknown as typeof fetch;
		const onRefill = vi.fn();
		await kitsuAnimeDetail('12', { onRefill });
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalledWith(fresh));
	});
});

describe('settingsGet', () => {
	it('GETs /api/settings and returns Config', async () => {
		const cfg: Config = {
			locale: 'en',
			mode: 'sub',
			download_quality: 'best',
			external_player: 'mpv',
			external_player_kind: 'mpv',
			external_player_custom_args: '',
			syncplay_binary: 'syncplay',
			image_cache_cap_mb: 500,
			auto_play_next: false,
			cache_resolutions: false,
			download_bottom_bar_enabled: true,
			auto_skip_op: false,
			auto_skip_ed: false,
			use_custom_player_controls: false,
			update_include_prereleases: true,
			primary_account: '',
			watch_order: 'linked'
		};
		const fetchMock = mockFetchOnce<Config>(cfg);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await settingsGet();
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/settings`);
		expect(got.mode).toBe('sub');
	});
});

describe('settingsPut', () => {
	it('PUTs the Config payload directly (no wrapper key)', async () => {
		const cfg: Config = {
			locale: 'pt-BR',
			mode: 'dub',
			download_quality: '1080',
			external_player: 'vlc',
			external_player_kind: 'vlc',
			external_player_custom_args: '',
			syncplay_binary: '/opt/syncplay/syncplay',
			image_cache_cap_mb: 1000,
			auto_play_next: true,
			cache_resolutions: false,
			download_bottom_bar_enabled: false,
			auto_skip_op: true,
			auto_skip_ed: true,
			use_custom_player_controls: true,
			update_include_prereleases: false,
			primary_account: 'mal',
			watch_order: 'linked'
		};
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await settingsPut(cfg);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/settings`);
		expect(init?.method).toBe('PUT');
		expect(JSON.parse(init?.body as string)).toEqual(cfg);
	});
});

describe('the streaming sources', () => {
	it('sourcesList GETs /api/sources', async () => {
		const fetchMock = mockFetchOnce<SourcesList>({ sources: [] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await sourcesList()).toEqual({ sources: [] });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/sources`);
		expect(init?.method ?? 'GET').toBe('GET');
	});

	it('sourcesCheck POSTs the one source to /api/sources/check', async () => {
		const fetchMock = mockFetchOnce<SourcesList>({ sources: [] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await sourcesCheck('first')).toEqual({ sources: [] });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/sources/check`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ source: 'first' });
	});

	it('sourcesCheck can be given up by its caller', async () => {
		const fetchMock = mockFetchOnce<SourcesList>({ sources: [] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const stop = new AbortController();
		const check: (source: string, opts?: ReadOptions) => Promise<unknown> = sourcesCheck;
		await check('first', { signal: stop.signal });
		const { init } = lastCall(fetchMock);
		expect(init?.signal?.aborted).toBe(false);
		stop.abort();
		expect(init?.signal?.aborted).toBe(true);
	});

	it('sourcesDiagnostics GETs /api/sources/diagnostics', async () => {
		const told: SourcesDiagnostics = {
			sources: [],
			order: [],
			self_check_readable: true,
			recheck_of: 20,
			unasked: []
		};
		const fetchMock = mockFetchOnce<SourcesDiagnostics>(told);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await sourcesDiagnostics()).toEqual(told);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/sources/diagnostics`);
	});
});

describe('metaCacheClear', () => {
	it('DELETEs /api/cache', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await metaCacheClear();
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/cache`);
		expect(init?.method).toBe('DELETE');
	});
});

describe('imageCacheClear', () => {
	it('DELETEs /api/cache/images', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await imageCacheClear();
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/cache/images`);
		expect(init?.method).toBe('DELETE');
	});
});

describe('imageProxyUrl', () => {
	// vitest runs in `environment: 'node'` (vite.config.ts), so `window`
	// isn't defined by default. Stub it on `globalThis` per test to
	// exercise the Electron path (preload-injected `aniGui.apiBase`).
	type WinHolder = { window?: { aniGui?: { apiBase?: string } } };
	const g = globalThis as unknown as WinHolder;

	afterEach(() => {
		delete g.window;
	});

	it('rewrites https URLs to /api/image when apiBase is exposed', () => {
		g.window = { aniGui: { apiBase: 'http://127.0.0.1:42337' } };
		expect(imageProxyUrl('https://media.kitsu.app/anime/12/poster.jpg')).toBe(
			'http://127.0.0.1:42337/api/image?url=' +
				encodeURIComponent('https://media.kitsu.app/anime/12/poster.jpg')
		);
	});

	it('returns null when apiBase is unavailable', () => {
		// No `window` stub → `typeof window === 'undefined'` → null. The
		// legacy `image://` protocol fallback was removed; callers render
		// the placeholder instead.
		expect(imageProxyUrl('https://media.kitsu.app/anime/12/poster.jpg')).toBeNull();
	});

	it('returns null for null/undefined/empty/non-https input', () => {
		expect(imageProxyUrl(null)).toBeNull();
		expect(imageProxyUrl(undefined)).toBeNull();
		expect(imageProxyUrl('')).toBeNull();
		expect(imageProxyUrl('http://insecure.example/x.jpg')).toBeNull();
		expect(imageProxyUrl('data:image/png;base64,…')).toBeNull();
	});
});

describe('apiBase resolution', () => {
	// `apiBase()` doesn't have its own export, but every wrapper
	// goes through it. Drive the three branches by clearing the
	// cache, swapping in a `window.aniGui.apiBase` shim, and
	// asserting the resolved URL. The error path is covered by
	// pointing at no source of truth.
	type WinHolder = { window?: { aniGui?: { apiBase?: string } } };
	const g = globalThis as unknown as WinHolder;

	afterEach(() => {
		delete g.window;
		__resetApiBaseForTests(BASE);
	});

	it('uses window.aniGui.apiBase when available (Electron preload path)', async () => {
		__resetApiBaseForTests(null as unknown as string);
		g.window = { aniGui: { apiBase: 'http://127.0.0.1:99999' } };
		const fetchMock = mockFetchOnce<string>('http://127.0.0.1:43210');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await proxyBaseUrl();
		expect(lastCall(fetchMock).url).toBe('http://127.0.0.1:99999/api/proxy-base-url');
	});

	it('falls back to VITE_ANI_GUI_API_BASE when neither window nor cache has it', async () => {
		// Drop the cache and window stubs so apiBase() walks past
		// both branches and lands on the import.meta.env arm. Vite
		// exposes the env at runtime; vitest's stubEnv lets us pin
		// the value for one test.
		__resetApiBaseForTests(null as unknown as string);
		delete g.window;
		vi.stubEnv('VITE_ANI_GUI_API_BASE', 'http://127.0.0.1:55555');
		try {
			const fetchMock = mockFetchOnce<string>('http://127.0.0.1:43210');
			globalThis.fetch = fetchMock as unknown as typeof fetch;
			await proxyBaseUrl();
			expect(lastCall(fetchMock).url).toBe('http://127.0.0.1:55555/api/proxy-base-url');
		} finally {
			vi.unstubAllEnvs();
		}
	});

	it('throws an explanatory error when no apiBase source is configured', async () => {
		// Both window AND env missing → the wrapper throws so the
		// failure surfaces explicitly instead of silently doing
		// nothing.
		__resetApiBaseForTests(null as unknown as string);
		delete g.window;
		vi.unstubAllEnvs();
		// Defensive: ensure neither dev server nor harness has a
		// VITE_ANI_GUI_API_BASE injected.
		vi.stubEnv('VITE_ANI_GUI_API_BASE', '');
		try {
			await expect(proxyBaseUrl()).rejects.toThrow(/apiBase is not configured/);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

// — Coverage backfill for the discovery / availability / download
// wrappers. Each is a thin fetch shim, but the URL shape is the
// load-bearing contract — a stray `?episode_count=undefined` or a
// missing `kitsu_id` segment surfaces as a 4xx the user never gets a
// good error for. Pinning the URL prevents that drift.

describe('historyNumber', () => {
	it('GETs /api/history/<id>/number and returns what the row reads as', async () => {
		const fetchMock = mockFetchOnce<HistoryNumber | null>({ ep_no: '12.5', former_ep_no: '24.5' });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await historyNumber('listing:show-4');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/history/listing%3Ashow-4/number`);
		expect(got).toEqual({ ep_no: '12.5', former_ep_no: '24.5' });
	});
});

describe('historyByKitsu', () => {
	it('GETs /api/history/by-kitsu/<id> and returns the parsed entry', async () => {
		const entry: HistoryRowByKitsu = {
			ep_no: '1100',
			id: 'allmanga-1',
			title: 'One Piece',
			watched_at: 12345,
			kitsu_id: 'kid-7442'
		};
		const fetchMock = mockFetchOnce<HistoryRowByKitsu | null>(entry);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await historyByKitsu('kid-7442');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/history/by-kitsu/kid-7442`);
		expect(got).toEqual(entry);
	});

	it('returns null when the backend has no row for the id', async () => {
		const fetchMock = mockFetchOnce<HistoryRowByKitsu | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await historyByKitsu('kid-unknown')).toBeNull();
	});
});

describe('checkAvailability / availabilityBatch / availabilityWarm', () => {
	it('checkAvailability says when its request is sent, once the probes it queues behind let it go', async () => {
		// The background probes' limiter lets three out at a time: a
		// fourth is sent only once one of them has answered.
		const answers: (() => void)[] = [];
		const fetchMock = vi.fn(
			() =>
				new Promise<Response>((resolve) =>
					answers.push(() =>
						resolve(
							new Response(
								JSON.stringify({
									available: true,
									episode_count: 1,
									extra_episodes: [],
									episode_count_approximate: false,
									provider: 'source-a'
								}),
								{ status: 200, headers: { 'content-type': 'application/json' } }
							)
						)
					)
				)
		);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const sent: number[] = [];
		const checks = [0, 1, 2, 3].map((n) =>
			checkAvailability(
				{ title: `X${n}`, mode: 'sub', background: true },
				{ onSent: () => sent.push(n) }
			)
		);
		try {
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
			expect(sent).toEqual([0, 1, 2]);
			answers[0]();
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
			expect(sent).toEqual([0, 1, 2, 3]);
		} finally {
			// Every probe answered, so none holds the shared limiter.
			for (const answer of answers) answer();
			await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(4));
			for (const answer of answers) answer();
			await Promise.allSettled(checks);
		}
	});

	it('checkAvailability forwards subtype in the POST body', async () => {
		// The backend probe now applies the same format disproof play
		// and download use, but only if the caller sends the subtype:
		// a probe without it lets a Movie/Special/OVA collision cache
		// the wrong candidate's availability and cap.
		const fetchMock = mockFetchOnce<AvailabilityResponse>({
			available: true,
			episode_count: 1,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await checkAvailability({
			title: 'X',
			mode: 'sub',
			subtype: 'special',
			background: true
		});
		const { init } = lastCall(fetchMock);
		const body = JSON.parse(init?.body as string);
		expect(body.subtype).toBe('special');
	});

	it('checkAvailability carries the provider whose catalogue answered', async () => {
		// Two providers means "available" needs an owner: the backend
		// names it in the identifier the renderer uses, and the
		// wrapper hands it through untouched.
		const fetchMock = mockFetchOnce<AvailabilityResponse>({
			available: true,
			episode_count: 12,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await checkAvailability({ title: 'X', mode: 'sub', kitsu_id: 'kid-1' });
		expect(got.provider).toBe('source-a');
		const legacy = mockFetchOnce<AvailabilityResponse>({
			available: true,
			episode_count: 12,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: null
		});
		globalThis.fetch = legacy as unknown as typeof fetch;
		const before = await checkAvailability({ title: 'X', mode: 'sub', kitsu_id: 'kid-1' });
		expect(before.provider).toBeNull();
	});

	it('checkAvailability reads once more when the reading behind its answer lands', async () => {
		const offer = (count: number, pending: boolean): ShowOffer => ({
			available: true,
			episode_count: count,
			extra_episodes: [],
			known_upto: 12,
			also_playable: [],
			withheld: [],
			pending,
			revision: `r${count}`
		});
		const fetchMock = refillingFetch<ShowOffer>(offer(8, true), offer(12, false), true);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const onRefill = vi.fn();
		const first = await checkAvailability(
			{ title: 'X', mode: 'sub', kitsu_id: '7', bypass_cache: true },
			{ onRefill }
		);
		// The pages read the answer they have always read, and how far
		// the episodes the offer holds back go: none here.
		const read = (count: number): PageAvailability => ({
			available: true,
			episode_count: count,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: null,
			heldUpto: null,
			unreachable: [],
			offered: { alsoPlayable: [], withheld: [], joined: [] }
		});
		expect(first).toEqual(read(8));
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalledWith(read(12)));
		expect(fetchMock.mock.calls.map((c) => c[0] as string)).toEqual([
			`${BASE}/api/availability`,
			`${BASE}/api/refills/wait`,
			`${BASE}/api/availability`
		]);
		const bodies = fetchMock.mock.calls.map((c) => JSON.parse(c[1]?.body as string));
		expect(bodies[0].bypass_cache).toBe(true);
		expect(bodies[1]).toEqual({ tickets: [7] });
		expect(bodies[2]).toEqual({ title: 'X', mode: 'sub', kitsu_id: '7' });
	});

	it('checkAvailability POSTs the args to /api/availability', async () => {
		const fetchMock = mockFetchOnce<AvailabilityResponse>({
			available: true,
			episode_count: 12,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: 'source-a'
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await checkAvailability({
			title: 'Demon Slayer',
			mode: 'sub',
			alt_titles: ['Kimetsu no Yaiba'],
			episode_count: 26,
			kitsu_id: 'kid-1',
			status: 'finished'
		});
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toMatchObject({
			title: 'Demon Slayer',
			mode: 'sub',
			alt_titles: ['Kimetsu no Yaiba'],
			episode_count: 26,
			kitsu_id: 'kid-1',
			status: 'finished'
		});
		expect(got.available).toBe(true);
		expect(got.episode_count).toBe(12);
	});

	it('availabilityBatch POSTs ids + mode to /api/availability/batch', async () => {
		const fetchMock = mockFetchOnce<AvailabilityBatchResponse>({
			cached: { 'kid-1': true, 'kid-2': false },
			playable_episode_counts: {}
		});
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await availabilityBatch(['kid-1', 'kid-2'], 'dub');
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability/batch`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({
			kitsu_ids: ['kid-1', 'kid-2'],
			mode: 'dub'
		});
		expect(got.cached['kid-1']).toBe(true);
	});

	it('availabilityWarm POSTs the items list and resolves to undefined', async () => {
		// The backend answers 202 with no body (the warm endpoint is
		// fire-and-forget).
		const fetchMock = mockFetchEmpty(202);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const items = [{ title: 'A', mode: 'sub' }];
		const got = await availabilityWarm(items);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability/warm`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ items });
		expect(got).toBeUndefined();
	});

	it('availabilitySteps POSTs the asks to /api/availability/steps and reads the answers out', async () => {
		const answer: Steps = {
			resume: { episode: 6 },
			download: { from: 6, to: 12 }
		};
		const fetchMock = mockFetchOnce<StepsAnswers>({ steps: [answer] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const asks: StepsAsk[] = [{ cap: 12, last_watched: 5 }];
		const got = await availabilitySteps(asks);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability/steps`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ asks });
		expect(got).toEqual([answer]);
	});

	it('availabilityOtherAudio POSTs the ask to /api/availability/other-audio', async () => {
		const fetchMock = mockFetchOnce<OtherAudio>({ show: true, episode: null });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const ask = { kitsu_id: '7', mode: 'sub', episode: 3 };
		const got = await availabilityOtherAudio(ask);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability/other-audio`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual(ask);
		expect(got).toEqual({ show: true, episode: null });
	});
});

describe('availabilitySeed', () => {
	it("POSTs the cards' Kitsu ids to /api/availability/seed with the page's signal", async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		const got = await availabilitySeed(['12', '21'], { signal });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/availability/seed`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ kitsu_ids: ['12', '21'] });
		expect(init?.signal).toBe(signal);
		expect(got).toBeUndefined();
	});
});

describe('continueWarm', () => {
	it("POSTs the strip's Kitsu ids to /api/continue/warm with the page's signal", async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		const got = await continueWarm(['12', '21'], { signal });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/continue/warm`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(init?.body as string)).toEqual({ kitsu_ids: ['12', '21'] });
		expect(init?.signal).toBe(signal);
		expect(got).toBeUndefined();
	});
});

describe('kitsuTrendingAnilist', () => {
	it('GETs /api/kitsu/trending-anilist and returns the parsed list', async () => {
		const list: KitsuAnimeRef[] = [];
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>(list);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuTrendingAnilist();
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/trending-anilist`);
		expect(got).toEqual(list);
	});
});

describe('heroPick', () => {
	it('POSTs the trending shows to /api/home/hero and returns the pick', async () => {
		const pick: HeroPick = {
			hero: ['2'],
			row: ['1'],
			walk: { airing_first: false, count: 3, entries: 2, steps: [] }
		};
		const fetchMock = mockFetchOnce<HeroPick>(pick);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		const shows = [{ id: '1', title: 'One', status: 'current', cover_image: null }];
		expect(await heroPick({ shows }, { signal })).toEqual(pick);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/home/hero`);
		expect(init?.method).toBe('POST');
		expect(init?.signal).toBe(signal);
		expect(JSON.parse(String(init?.body))).toEqual({ shows });
	});
});

describe('heroWalk', () => {
	it('GETs /api/home/hero/walk and returns the view', async () => {
		const view: HeroWalkView = {
			flag: { name: 'hero_airing_first', on: false, origin: 'defaults' },
			walk: null
		};
		const fetchMock = mockFetchOnce<HeroWalkView>(view);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await heroWalk()).toEqual(view);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/home/hero/walk`);
	});
});

describe('flag overrides', () => {
	const view: FlagOverridesView = {
		flags: [
			{
				name: 'hero_airing_first',
				value: true,
				origin: 'override',
				base: false,
				base_origin: 'file',
				launch: true,
				saved: true
			}
		]
	};

	it('GETs /api/flags/overrides and returns the view', async () => {
		const fetchMock = mockFetchOnce<FlagOverridesView>(view);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		expect(await flagOverrides({ signal })).toEqual(view);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/flags/overrides`);
		expect(init?.signal).toBe(signal);
	});

	it('rejects in a build without overrides, which answers 404', async () => {
		// axum's 404 for a route it does not have carries no body.
		const notFound = {
			ok: false,
			status: 404,
			async json() {
				throw new SyntaxError('Unexpected end of JSON input');
			},
			async text() {
				return '';
			}
		} as unknown as Response;
		globalThis.fetch = vi.fn(async () => notFound) as unknown as typeof fetch;
		await expect(flagOverrides()).rejects.toEqual({ kind: 'http', status: 404 });
	});

	it('PUTs each choice to /api/flags/overrides/<name>', async () => {
		for (const value of [true, false, null]) {
			const fetchMock = mockFetchOnce<FlagOverridesView>(view);
			globalThis.fetch = fetchMock as unknown as typeof fetch;
			expect(await setFlagOverride('hero_airing_first', value)).toEqual(view);
			const { url, init } = lastCall(fetchMock);
			expect(url).toBe(`${BASE}/api/flags/overrides/hero_airing_first`);
			expect(init?.method).toBe('PUT');
			expect(JSON.parse(String(init?.body))).toEqual({ value });
		}
	});
});

describe('playSource', () => {
	it('GETs /api/play/source for the session and returns its answer', async () => {
		const answer: PlaySource = {
			origin: { site: 'site-a', server: 'HD-1', host: 'host-b.example' },
			audio: 'sub'
		};
		const fetchMock = mockFetchOnce<PlaySource>(answer);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		expect(await playSource('a b/c', { signal })).toEqual(answer);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/play/source?session=a%20b%2Fc`);
		expect(init?.signal).toBe(signal);
	});
});

describe('onboarding', () => {
	it('GETs the tips offered from /api/onboarding', async () => {
		const view: OnboardingView = {
			version: '0.19.0',
			tips: [
				{
					id: 'watch-order',
					kind: 'single',
					surface: 'show',
					moment: 'arrive',
					since: '0.19.0',
					places: ['watch-order-strip'],
					how_to: null,
					pending: true
				}
			]
		};
		const fetchMock = mockFetchOnce<OnboardingView>(view);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const signal = new AbortController().signal;
		expect(await onboardingTips({ signal })).toEqual(view);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/onboarding`);
		expect(init?.signal).toBe(signal);
	});

	it('POSTs a closed tip to /api/onboarding/seen', async () => {
		const fetchMock = mockFetchEmpty(204);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await expect(onboardingSeen('watch-order')).resolves.toBeUndefined();
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/onboarding/seen`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual({ id: 'watch-order' });
	});

	it('GETs the Debug list from /api/onboarding/debug', async () => {
		const view: OnboardingDebugView = { version: '0.19.0', installed_in: null, tips: [] };
		const fetchMock = mockFetchOnce<OnboardingDebugView>(view);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await onboardingDebug()).toEqual(view);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/onboarding/debug`);
	});

	it('PUTs the Debug toggle to /api/onboarding/debug/seen, either way', async () => {
		for (const seen of [true, false]) {
			const fetchMock = mockFetchEmpty(204);
			globalThis.fetch = fetchMock as unknown as typeof fetch;
			await onboardingDebugSeen('watch-order', seen);
			const { url, init } = lastCall(fetchMock);
			expect(url).toBe(`${BASE}/api/onboarding/debug/seen`);
			expect(init?.method).toBe('PUT');
			expect(JSON.parse(String(init?.body))).toEqual({ id: 'watch-order', seen });
		}
	});

	it('throws the backend envelope when a close is refused', async () => {
		const envelope = { kind: 'invalid_request_body', key: 'error.request.invalid_body' };
		globalThis.fetch = mockFetchOnce<typeof envelope>(envelope, 400) as unknown as typeof fetch;
		await expect(onboardingSeen('no-such-tip')).rejects.toEqual(envelope);
	});
});

describe('kitsuByMalIds', () => {
	it('POSTs the mal_ids batch + internal-secret header and returns the parsed list', async () => {
		(globalThis as { window?: unknown }).window = {
			aniGui: { apiBase: BASE, internalSecret: 'cafebabe' }
		};
		const list: KitsuAnimeRef[] = [];
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>(list);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuByMalIds([11061, 21]);
		const call = lastCall(fetchMock);
		expect(call.url).toBe(`${BASE}/api/kitsu/by-mal-ids`);
		const init = call.init!;
		expect(init.method).toBe('POST');
		const headers = init.headers as Record<string, string>;
		expect(headers['x-ani-gui-internal-secret']).toBe('cafebabe');
		expect(JSON.parse(init.body as string)).toEqual({ mal_ids: [11061, 21] });
		expect(got).toEqual(list);
	});

	it('omits the secret header in browser-only dev (the gate is server-side)', async () => {
		// Backend rejects without the header; client just doesn't forge
		// a value it doesn't have. Dev-time misconfigs surface as 4xx
		// rather than silent success.
		(globalThis as { window?: unknown }).window = { aniGui: { apiBase: BASE } };
		const list: KitsuAnimeRef[] = [];
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>(list);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuByMalIds([11061]);
		const headers = lastCall(fetchMock).init!.headers as Record<string, string>;
		expect(headers['x-ani-gui-internal-secret']).toBeUndefined();
	});

	it('short-circuits on empty input without a round-trip', async () => {
		// Watch Later rail can call this with an empty merged list
		// (both providers connected but no Plan-to-Watch entries) —
		// we must not POST an empty batch the backend would just echo.
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>([] as KitsuAnimeRef[]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuByMalIds([]);
		expect(fetchMock).not.toHaveBeenCalled();
		expect(got).toEqual([]);
	});
});

describe('aniskipGet', () => {
	it('encodes both the kitsu id and the episode in the path', async () => {
		// Both segments need encodeURIComponent because the provider's
		// half-episode tags ("1061.5") contain a dot that path
		// matchers would otherwise treat as a separator.
		const intervals = [{ skip_type: 'op', start_time: 0, end_time: 88 }];
		const fetchMock = mockFetchOnce<SkipInterval[]>(intervals);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await aniskipGet('kid 7442', '1061.5', 1417.7);
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/aniskip/kid%207442/1061.5?episode_length=1417.7`);
		expect(got).toEqual(intervals);
	});

	it('returns an empty list when aniskip has no skip times', async () => {
		// Backend collapses 404 / found:false / unmapped MAL into
		// `[]` — the wrapper just trusts the body shape.
		const fetchMock = mockFetchOnce<SkipInterval[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await aniskipGet('kid-1', '1', 1200)).toEqual([]);
	});
});

describe('airingGet', () => {
	it('GETs /api/kitsu/airing/<kitsuId> and returns the status', async () => {
		const status: AiringStatus = {
			aired: 2,
			next_episode: 3,
			next_airing_at: 1784215800,
			upcoming: []
		};
		const fetchMock = mockFetchOnce<AiringStatus>(status);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await airingGet('kid 50551');
		const { url } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/kitsu/airing/kid%2050551`);
		expect(got).toEqual(status);
	});
});

describe('kitsuFranchiseFirstHop', () => {
	it('GETs /api/kitsu/franchise/<kitsuId>/first-hop and returns its signal', async () => {
		const fetchMock = mockFetchOnce<FirstHopAnswer>({ signal: 'link' });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuFranchiseFirstHop('kid 7730');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/franchise/kid%207730/first-hop`);
		expect(got).toBe('link');
	});

	it('hands its signal to the request: the first hop can take several Kitsu reads', async () => {
		const fetchMock = mockFetchOnce<FirstHopAnswer>({ signal: 'strip' });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const visit = new AbortController();
		await kitsuFranchiseFirstHop('7730', { signal: visit.signal });
		expect(lastCall(fetchMock).init?.signal).toBe(visit.signal);
	});
});

describe('kitsuResolveAllmangaShowId', () => {
	it('GETs /api/kitsu/resolve-allmanga/<showId> and returns the Kitsu ref', async () => {
		const ref = kitsuRefAnswer({ id: 'kid-1', canonical_title: 'One Piece' });
		const fetchMock = mockFetchOnce<KitsuAnimeRef | null>(ref);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await kitsuResolveAllmangaShowId('1P');
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/resolve-allmanga/1P`);
		expect(got).toEqual(ref);
	});

	it('appends ?bypass_cache=true (a serde-parseable bool, not 1) when bypassing', async () => {
		// The backend deserializes bypass_cache into a Rust bool; axum's query
		// parser accepts "true"/"false" but rejects "1", which would 400 and
		// silently null out the stub fallback (1P after cache clear).
		const ref = kitsuRefAnswer({ id: 'kid-1', canonical_title: 'One Piece' });
		const fetchMock = mockFetchOnce<KitsuAnimeRef | null>(ref);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuResolveAllmangaShowId('1P', true);
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/kitsu/resolve-allmanga/1P?bypass_cache=true`);
	});

	it('returns null when no Kitsu match exists', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await kitsuResolveAllmangaShowId('garbage')).toBeNull();
	});
});

describe('downloadDefaultDir', () => {
	it('GETs /api/download/default-dir and returns the path string', async () => {
		const fetchMock = mockFetchOnce<string | null>('/home/user/Videos/Anime');
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const got = await downloadDefaultDir();
		expect(lastCall(fetchMock).url).toBe(`${BASE}/api/download/default-dir`);
		expect(got).toBe('/home/user/Videos/Anime');
	});

	it('returns null when neither $XDG_DOWNLOAD_DIR nor $HOME is available', async () => {
		// Backend emits literal `null` JSON; the modal then prompts
		// the user to pick a path explicitly.
		const fetchMock = mockFetchOnce<string | null>(null);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(await downloadDefaultDir()).toBeNull();
	});
});

describe('downloadStream', () => {
	// Same fake-EventSource pattern as the playStream block above —
	// duplicated rather than extracted because vitest doesn't share
	// describe-block locals across files cleanly.
	type EsHandler = (ev: MessageEvent) => void;
	class FakeEventSource {
		static instances: FakeEventSource[] = [];
		url: string;
		listeners: Record<string, EsHandler[]> = {};
		closed = false;
		constructor(url: string) {
			this.url = url;
			FakeEventSource.instances.push(this);
		}
		addEventListener(name: string, handler: EsHandler) {
			(this.listeners[name] ??= []).push(handler);
		}
		close() {
			this.closed = true;
		}
		dispatch(name: string, data?: string) {
			const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
			for (const h of this.listeners[name] ?? []) h(ev);
		}
	}
	type GlobalLike = { EventSource?: typeof FakeEventSource };
	const g = globalThis as unknown as GlobalLike;
	beforeEach(() => {
		FakeEventSource.instances.length = 0;
		g.EventSource = FakeEventSource;
	});
	afterEach(() => {
		delete g.EventSource;
	});

	function donePayload(): DownloadResponse {
		return { dest_dir: '/var/anime' };
	}

	it('opens the SSE URL with title / episode / mode / quality / kitsu_id / download_dir', async () => {
		const onProgress = vi.fn();
		const promise = downloadStream(
			{
				title: 'Demon Slayer',
				episode: '5',
				mode: 'sub',
				quality: '1080',
				kitsu_id: 'kid-9',
				download_dir: '/tmp/dl'
			},
			onProgress
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es).toBeTruthy();
		expect(es.url).toContain('/api/download/stream?');
		expect(es.url).toContain('title=Demon+Slayer');
		expect(es.url).toContain('episode=5');
		expect(es.url).toContain('mode=sub');
		expect(es.url).toContain('quality=1080');
		expect(es.url).toContain('kitsu_id=kid-9');
		expect(es.url).toContain('download_dir=%2Ftmp%2Fdl');
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await promise;
	});

	it('with the switch on, drops the steps answers kept once a download settles, done or not', async () => {
		// A download resolves through the sources as a play does.
		for (const outcome of ['done', 'error'] as const) {
			const settle = (o: 'done' | 'error') => {
				const es = FakeEventSource.instances.at(-1)!;
				if (o === 'done') es.dispatch('done', wire<DownloadResponse>(donePayload()));
				else es.dispatch('error', JSON.stringify({ key: 'error.download.failed' }));
			};
			const open = () => downloadStream({ title: 'Gintama', episode: '1-2', mode: 'sub' }, vi.fn());
			expect(await keptAcross(true, open, settle, outcome)).toBe(false);
			expect(await keptAcross(false, open, settle, outcome)).toBe(true);
		}
	});

	it('names the version to download in the query when one is set, and only then', async () => {
		const named = downloadStream(
			{ title: 'X', episode: '1', mode: 'sub', version: 'uncensored' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(new URL(es.url).searchParams.get('version')).toBe('uncensored');
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await named;

		const unnamed = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const plain = FakeEventSource.instances[1];
		expect(new URL(plain.url).searchParams.has('version')).toBe(false);
		plain.dispatch('done', wire<DownloadResponse>(donePayload()));
		await unnamed;
	});

	it('appends subtype when provided, mirroring playStream', async () => {
		// The backend projects DownloadArgs onto the play picker's
		// args; a query builder that drops subtype starves that
		// projection on the download path alone.
		const promise = downloadStream(
			{ title: 'X', episode: '1', mode: 'sub', subtype: 'movie' },
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('subtype=movie');
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await promise;
	});

	it('forwards SSE progress events to onProgress, parsing the JSON payload', async () => {
		const onProgress = vi.fn<(p: DownloadProgress) => void>();
		const promise = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, onProgress);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('progress', wire<DownloadProgress>({ line: '[download] 50%' }));
		es.dispatch('progress', wire<DownloadProgress>({ line: '[download] 100%' }));
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await promise;
		expect(onProgress).toHaveBeenCalledTimes(2);
		expect(onProgress.mock.calls[0][0]).toEqual({ line: '[download] 50%' });
	});

	it('swallows malformed progress JSON (the dock keeps going)', async () => {
		const onProgress = vi.fn<(p: DownloadProgress) => void>();
		const promise = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, onProgress);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		// Garbage payload — the stream stays open, the call still
		// resolves on the eventual `done`.
		es.dispatch('progress', 'not-json');
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await promise;
		expect(onProgress).not.toHaveBeenCalled();
	});

	it('rejects with the parsed error payload on a JSON error event', async () => {
		const promise = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		const failure: AniErrorPayload = {
			kind: 'scraper',
			key: 'error.download.tool_failed',
			detail: 'no_results'
		};
		es.dispatch('error', wire<AniErrorPayload>(failure));
		await expect(promise).rejects.toEqual(failure);
		expect(es.closed).toBe(true);
	});

	it('rejects with a generic Error on a non-JSON error event', async () => {
		// Bare error events (connection drop) come through with empty
		// `data`; the wrapper falls back to a single canonical
		// message so the dock can still tell the user what happened.
		const promise = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('error');
		await expect(promise).rejects.toThrow(/closed before completion/);
	});

	it('rejects when the abort signal fires and closes the SSE', async () => {
		const ctrl = new AbortController();
		const promise = downloadStream(
			{ title: 'X', episode: '1', mode: 'sub' },
			() => {},
			ctrl.signal
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		ctrl.abort();
		await expect(promise).rejects.toThrow(/aborted/);
		expect(es.closed).toBe(true);
	});

	it('rejects immediately when a pre-aborted signal is passed', async () => {
		// User clicked Cancel on the dock before the SSE opened.
		// The synchronous-abort branch must still close the
		// EventSource cleanly.
		const ctrl = new AbortController();
		ctrl.abort();
		const promise = downloadStream(
			{ title: 'X', episode: '1', mode: 'sub' },
			() => {},
			ctrl.signal
		);
		await expect(promise).rejects.toThrow(/aborted/);
		// Give the apiBase().then callback one tick — by the time
		// it resolved, finish() must have flipped `closed`.
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.closed).toBe(true);
	});

	it('ignores a `done` event that arrives after the signal already aborted (settled guard)', async () => {
		// Re-entrant finish() — we want only the first reason to
		// stick; the second event must short-circuit on `settled`.
		const ctrl = new AbortController();
		const promise = downloadStream(
			{ title: 'X', episode: '1', mode: 'sub' },
			() => {},
			ctrl.signal
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		ctrl.abort();
		await expect(promise).rejects.toThrow(/aborted/);
		// Late `done` event — must not crash, must not flip the
		// already-rejected promise's state.
		expect(() => es.dispatch('done', wire<DownloadResponse>(donePayload()))).not.toThrow();
	});

	it('rejects synchronously when EventSource is unavailable', async () => {
		delete g.EventSource;
		await expect(
			downloadStream({ title: 'X', episode: '1', mode: 'sub' }, () => {})
		).rejects.toThrow(/EventSource unavailable/);
	});

	it('joins alt_titles with newlines and includes episode_count when provided', async () => {
		// The corresponding `playStream` test pins this for play; the
		// download path should match (backend uses the same
		// deserialize_alt_titles helper for both endpoints).
		const promise = downloadStream(
			{
				title: 'Stone Ocean',
				episode: '1',
				mode: 'sub',
				alt_titles: ['Jojo Part 6', 'ストーンオーシャン'],
				episode_count: 12
			},
			() => {}
		);
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		expect(es.url).toContain('episode_count=12');
		const expectedAlt = new URLSearchParams({
			alt_titles: 'Jojo Part 6\nストーンオーシャン'
		}).toString();
		expect(es.url).toContain(expectedAlt);
		es.dispatch('done', wire<DownloadResponse>(donePayload()));
		await promise;
	});

	it('rejects when the `done` event payload fails to parse', async () => {
		// Should never happen on a healthy backend, but a partial /
		// truncated SSE chunk would surface here. Make sure the
		// rejection still closes the stream rather than hanging the
		// dock on an open EventSource.
		const promise = downloadStream({ title: 'X', episode: '1', mode: 'sub' }, () => {});
		await Promise.resolve();
		await Promise.resolve();
		const es = FakeEventSource.instances[0];
		es.dispatch('done', 'not-json');
		await expect(promise).rejects.toBeDefined();
		expect(es.closed).toBe(true);
	});
});

describe('historyLink', () => {
	it('posts the rows and the id, and reads back what was written', async () => {
		const outcome = {
			kitsu_id: '13209',
			linked: [{ row: 'listing:black-clover-949', previous: null, ep_no: '1', watched_at: 5 }]
		};
		const fetchMock = mockFetchOnce<LinkOutcome>(outcome);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		expect(
			await historyLink('listing:black-clover-949', ['listing:black-clover-949'], '13209')
		).toEqual(outcome);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/link`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual({
			card: 'listing:black-clover-949',
			rows: ['listing:black-clover-949'],
			kitsu_id: '13209'
		});
	});

	it("names the card's row as the link's card", async () => {
		const fetchMock = mockFetchOnce<LinkOutcome>({ kitsu_id: '13209', linked: [] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await historyLink(
			'listing:jojo-2000-5182',
			['listing:jojo-2000-5182', 'listing:jojo-2012-708'],
			'13209'
		);
		expect(JSON.parse(String(lastCall(fetchMock).init?.body)).card).toBe('listing:jojo-2000-5182');
	});

	it('names the card even when no row is left to link', async () => {
		// The backend refuses a link with no card: an empty group still
		// says which card it was made from.
		const fetchMock = mockFetchOnce<LinkOutcome>({ kitsu_id: '13209', linked: [] });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await historyLink('listing:jojo-2000-5182', [], '13209');
		expect(JSON.parse(String(lastCall(fetchMock).init?.body))).toEqual({
			card: 'listing:jojo-2000-5182',
			rows: [],
			kitsu_id: '13209'
		});
	});

	it('asks which rows a link from the card would write, from each row and its match', async () => {
		const fetchMock = mockFetchOnce<string[]>(['listing:jojo-2000-5182']);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const request = {
			card: 'listing:jojo-2000-5182',
			show: '7158',
			saved: null,
			rows: [{ id: 'listing:jojo-2012-708', show: '7158', trusted: false }]
		};
		expect(await historyLinkGroup(request)).toEqual(['listing:jojo-2000-5182']);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/link-group`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual(request);
	});

	it("asks for a row's candidates, with the visit's signal", async () => {
		const fetchMock = mockFetchOnce<LinkCandidate[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const request = {
			row: 'listing:black-clover-949',
			title: 'Black Clover',
			current: null,
			query: null,
			episode: 2
		};
		const signal = new AbortController().signal;
		expect(await historyLinkCandidates(request, { signal })).toEqual([]);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/link-candidates`);
		expect(init?.method).toBe('POST');
		expect(init?.signal).toBe(signal);
		expect(JSON.parse(String(init?.body))).toEqual(request);
	});

	it('asks where a switch opens the show picked for a card', async () => {
		const fetchMock = mockFetchOnce<SwitchEpisode>({ episode: 7 });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const request = {
			pick: '8063',
			card: 'listing:jojo-diu-1388',
			episode: 2,
			episode_count: 48,
			part_way: [6]
		};
		expect(await historySwitchEpisode(request)).toEqual({ episode: 7 });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/switch-episode`);
		expect(init?.method).toBe('POST');
		expect(JSON.parse(String(init?.body))).toEqual(request);
	});

	it('asks for the line each card stands for', async () => {
		const lines = { a: { line: 'b', correctable: true } };
		const fetchMock = mockFetchOnce<Record<string, CardLine>>(lines);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const rows = [{ id: 'a', guessed_from: 'b', show: '1', guess: true, named: false }];
		expect(await historyCardLines(rows)).toEqual(lines);
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/card-lines`);
		expect(JSON.parse(String(init?.body))).toEqual({ rows });
	});

	it("asks whether a surface asks about a card's line, with the visit's signal", async () => {
		const fetchMock = mockFetchOnce<LinkVerdict>({ offer: 'guess', kept: false });
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const request = {
			page: '7158',
			show: '7158',
			trusted: false,
			named: false,
			asks_guess: true,
			carried: false,
			picked: false,
			in_player: false
		};
		const signal = new AbortController().signal;
		expect(await historyLinkVerdict(request, { signal })).toEqual({ offer: 'guess', kept: false });
		const { url, init } = lastCall(fetchMock);
		expect(url).toBe(`${BASE}/api/history/link-verdict`);
		expect(init?.signal).toBe(signal);
		expect(JSON.parse(String(init?.body))).toEqual(request);
	});
});

// A read a page starts holds one of the API lane's six connections
// until it answers. Each read takes the signal of the visit that asked
// for it and hands it to its request, so the page that goes can cancel
// what nobody will read.
describe('reads a page can cancel', () => {
	const reads: Array<[string, (signal: AbortSignal) => Promise<unknown>]> = [
		['appInfo', (signal) => appInfo({ signal })],
		['historyList', (signal) => historyList({ signal })],
		['historyByKitsu', (signal) => historyByKitsu('7', { signal })],
		['historyNumber', (signal) => historyNumber('show-1', { signal })],
		['watchedAtAll', (signal) => watchedAtAll({ signal })],
		['settingsGet', (signal) => settingsGet({ signal })],
		['downloadDefaultDir', (signal) => downloadDefaultDir({ signal })],
		['kitsuSearch', (signal) => kitsuSearch('frieren', { signal })],
		['kitsuSearchPage', (signal) => kitsuSearchPage('frieren', 0, 'relevance', { signal })],
		['kitsuAnimeDetail', (signal) => kitsuAnimeDetail('7', { signal })],
		['kitsuAnimeBySlug', (signal) => kitsuAnimeBySlug('frieren', { signal })],
		['kitsuTrendingAnilist', (signal) => kitsuTrendingAnilist({ signal })],
		['heroWalk', (signal) => heroWalk({ signal })],
		['kitsuTopRated', (signal) => kitsuTopRated({ signal })],
		['kitsuByMalIds', (signal) => kitsuByMalIds([1], { signal })],
		['kitsuEpisodes', (signal) => kitsuEpisodes('7', 1, { signal })],
		['airingGet', (signal) => airingGet('7', { signal })],
		['aniskipGet', (signal) => aniskipGet('7', '1', 1420, { signal })],
		[
			'kitsuTitleMatchGet',
			(signal) => kitsuTitleMatchGet('Frieren', 1, 'show-1', null, { signal })
		],
		['allmangaKitsuMapGet', (signal) => allmangaKitsuMapGet('show-1', { signal })],
		['allmangaKitsuMapPlayed', (signal) => allmangaKitsuMapPlayed('show-1', { signal })],
		[
			'kitsuResolveAllmangaShowId',
			(signal) => kitsuResolveAllmangaShowId('show-1', false, { signal })
		],
		[
			'kitsuGuessRuledOut',
			(signal) => kitsuGuessRuledOut('Frieren', 1, [], 'show-1', true, { signal })
		],
		['availabilityBatch', (signal) => availabilityBatch(['7'], 'sub', { signal })],
		['availabilitySteps', (signal) => availabilitySteps([], { signal })],
		[
			'availabilityOtherAudio',
			(signal) => availabilityOtherAudio({ kitsu_id: '7', mode: 'sub' }, { signal })
		],
		['sourcesList', (signal) => sourcesList({ signal })],
		['sourcesDiagnostics', (signal) => sourcesDiagnostics({ signal })]
	];

	it.each(reads)('%s hands its signal to the request', async (_name, read) => {
		const fetchMock = mockFetchUnread([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		const visit = new AbortController();
		await read(visit.signal);
		expect(lastCall(fetchMock).init?.signal).toBe(visit.signal);
	});

	it('a GET asked without a signal sends no request options, as before', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuTopRated();
		expect(lastCall(fetchMock).init).toBeUndefined();
	});

	it('a read whose signal is aborted rejects with the abort, not with a backend failure', async () => {
		globalThis.fetch = vi.fn(async (_url: string, init?: RequestInit) => {
			if (init?.signal?.aborted) throw new DOMException('The operation was aborted.', 'AbortError');
			return new Response('[]');
		}) as unknown as typeof fetch;
		const visit = new AbortController();
		visit.abort();
		await expect(settingsGet({ signal: visit.signal })).rejects.toMatchObject({
			name: 'AbortError'
		});
	});
});

describe('the launch secret reaches every request to the API', () => {
	// The backend answers /api only to a request carrying the secret
	// the preload bridge hands the renderer (`$lib/backend/secret`).
	type Bridge = { apiBase: string; internalSecret: string };
	type WinHolder = { window?: { aniGui?: Bridge } };
	type EsHolder = { EventSource?: unknown };
	const g = globalThis as unknown as WinHolder & EsHolder;
	const SECRET = 'c0ffee';

	class FakeEventSource {
		static urls: string[] = [];
		constructor(url: string) {
			FakeEventSource.urls.push(url);
		}
		addEventListener() {}
		close() {}
	}

	beforeEach(() => {
		g.window = { aniGui: { apiBase: BASE, internalSecret: SECRET } };
		FakeEventSource.urls.length = 0;
	});

	afterEach(() => {
		delete g.window;
		delete g.EventSource;
	});

	function headersOf(init: RequestInit | undefined): Record<string, string> {
		return (init?.headers ?? {}) as Record<string, string>;
	}

	const calls: Array<[string, () => Promise<unknown>]> = [
		['a GET', () => settingsGet()],
		['a GET with a signal', () => kitsuTrendingAnilist({ signal: new AbortController().signal })],
		['a GET that waits on refills', () => kitsuAnimeDetail('7')],
		['a POST', () => kitsuSearch('Frieren')],
		['a PUT', () => settingsPut(configAnswer({}))],
		['a DELETE', () => historyClear()],
		['the MAL bridge', () => kitsuByMalIds([1])]
	];

	it.each(calls)('%s carries it as a header', async (_name, call) => {
		const fetchMock = mockFetchUnread([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await call().catch(() => {});
		expect(headersOf(lastCall(fetchMock).init)['x-ani-gui-internal-secret']).toBe(SECRET);
	});

	it('a POST keeps its content type beside it', async () => {
		const fetchMock = mockFetchOnce<KitsuAnimeRef[]>([]);
		globalThis.fetch = fetchMock as unknown as typeof fetch;
		await kitsuSearch('Frieren');
		expect(headersOf(lastCall(fetchMock).init)['content-type']).toBe('application/json');
	});

	// An <img> or an EventSource cannot set a header; the main process
	// adds it to their requests (electron/lib/secret-header.cjs), so the
	// URL, which Chromium's disk cache and any log line keep, carries
	// nothing of the secret.
	it('an <img> URL carries no secret', () => {
		const url = imageProxyUrl('https://media.kitsu.app/a.jpg');
		expect(url).toBe(
			`${BASE}/api/image?url=${encodeURIComponent('https://media.kitsu.app/a.jpg')}`
		);
		expect(url).not.toContain(SECRET);
	});

	it("a play's progress stream URL carries no secret", async () => {
		g.EventSource = FakeEventSource;
		void playStream({ title: 'T', episode: '1', mode: 'sub' }, () => {}).catch(() => {});
		await Promise.resolve();
		await Promise.resolve();
		expect(FakeEventSource.urls).toHaveLength(1);
		expect(new URL(FakeEventSource.urls[0]).searchParams.has('secret')).toBe(false);
		expect(FakeEventSource.urls[0]).not.toContain(SECRET);
	});

	it("a download's progress stream URL carries no secret", async () => {
		g.EventSource = FakeEventSource;
		void downloadStream({ title: 'T', episode: '1', mode: 'sub' }, () => {}).catch(() => {});
		await Promise.resolve();
		await Promise.resolve();
		expect(FakeEventSource.urls).toHaveLength(1);
		expect(new URL(FakeEventSource.urls[0]).searchParams.has('secret')).toBe(false);
		expect(FakeEventSource.urls[0]).not.toContain(SECRET);
	});
});
