/**
 * How a player spec starts playback: as a viewer does, by clicking the
 * home page's Continue card, on a stream the spec serves itself.
 *
 * The click runs the app's own playback path end to end. The renderer
 * asks the backend's resolve lane to play the card's episode
 * (`/api/play/stream`); the backend answers from its resolution cache,
 * checks that the stream there still answers, opens the session and
 * hands it back; the renderer opens the player on it, and the player
 * fetches through the backend's stream proxy. The one step a spec
 * cannot take for real is the provider walk that would have put the row
 * in the cache, since the backend is kept off the network: so the
 * profile turns replays on (`writeReplayConfig`), and the play request
 * is let through to the backend only once the row it reads has been
 * written, naming the spec's stream (lib/e2e-replay.cjs).
 *
 * Everything else the pages ask the API is answered by the stubs
 * below, through stubs.ts's `answer`: the show, its episode, a history
 * with the show on it so the Continue card is there to click, and the
 * settings the spec names. Two requests go to the backend instead: the
 * hero's pick, and, for a spec that asks, the player's source label.
 * The backend reads its own settings from the profile's config.
 */
import { expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';
import {
	REPLAY_CONFIG,
	metadataDb,
	replayKey,
	replayRow,
	seedReplay
} from '../lib/e2e-replay.cjs';
import {
	appInfo,
	continueHistory,
	continueKitsuEpisode6,
	continueKitsuMatch,
	defaultSettings,
	topRated,
	trending
} from './fixtures/kitsu';
import { remountFirstPage } from './launch';
import { answer } from './stubs';

/** The episode the Continue card plays: the history's last (5), plus
 *  one. */
export const CONTINUE_EPISODE = 6;

/** The stream a play is answered with. */
export interface ReplayStream {
	upstreamUrl: string;
	mediaKind: 'hls' | 'mp4';
	/** Sidecar tracks the session lists, fetched by the backend from
	 *  these URLs. */
	subtitles?: { lang: string; label: string; default: boolean; url: string }[];
	/** Where the stream came from, in place of the fixture row's. */
	origin?: { site: string; server?: string; host?: string };
}

/** Writes the profile's config with replays on, after `before`'s
 *  lines. `profile` is the directory the launch's XDG_CONFIG_HOME is
 *  `config` under. */
export function writeReplayConfig(profile: string, before = ''): void {
	const dir = path.join(profile, 'config', 'ani-gui');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(path.join(dir, 'config.toml'), `${before}${REPLAY_CONFIG}`);
}

export interface RealPlay {
	/** The cache keys written, one per play of the card's episode. */
	seeded: string[];
	/** The episode the Continue card plays. */
	episode: number;
	/** The episode each watch the renderer recorded names
	 *  (`/api/play/mark-watched`). */
	marked: string[];
}

/** A show the Continue card plays in place of the fixture's: the show
 *  the pages are answered with, and the episode the card plays, which
 *  the history puts one past its last watch. */
export interface ContinueShow {
	match: Record<string, unknown>;
	episode: { number: number } & Record<string, unknown>;
}

/**
 * Answers the pages' API requests with stubs, and lets every play
 * request through to the backend — the card's episode's once its row
 * is written. Then mounts the first page again, so the home page asks
 * through the stubs. `profile` is the launch's profile directory
 * (XDG_CACHE_HOME is `cache` under it).
 *
 * A play of any other episode — the warm the player sends for the next
 * one — reaches the backend with no row to read and resolves afresh,
 * which the offline backend cannot do; nothing the specs assert rides
 * on it.
 */
export async function routeRealPlay(
	page: Page,
	{
		profile,
		settings,
		stream,
		show,
		source = false
	}: {
		profile: string;
		settings: Record<string, unknown>;
		/** The stream the card's play replays; none for a play that
		 *  replays nothing (with the video sources switched on, a play
		 *  naming a Kitsu entry is theirs: sources-play.ts). */
		stream?: ReplayStream;
		show?: ContinueShow;
		/** Let the player's source label ask the backend. */
		source?: boolean;
	}
): Promise<RealPlay> {
	const db = metadataDb(path.join(profile, 'cache'));
	const match = show?.match ?? continueKitsuMatch;
	const episodeShown = show?.episode ?? continueKitsuEpisode6;
	const playEpisode = show?.episode.number ?? CONTINUE_EPISODE;
	const history = show
		? [{ ...continueHistory[0], ep_no: String(playEpisode - 1) }]
		: continueHistory;
	const seeded: string[] = [];
	const marked: string[] = [];
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		if (p === '/api/play/stream' || p === '/api/play') {
			const asked =
				p === '/api/play/stream'
					? u.searchParams
					: (JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>);
			const episode =
				asked instanceof URLSearchParams ? asked.get('episode') : String(asked.episode ?? '');
			if (stream && episode === String(playEpisode)) {
				const key = replayKey(asked);
				seedReplay(db, key, replayRow({ ...stream, episode: playEpisode }));
				seeded.push(key);
			}
			return r.continue();
		}
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		// The watch the renderer records once the player opened on the
		// play; the backend would write it to the profile's history.
		if (p === '/api/play/mark-watched') {
			const body = JSON.parse(r.request().postData() ?? '{}') as { episode?: unknown };
			marked.push(String(body.episode ?? ''));
			return answer(r, { status: 204 });
		}
		// A hand-off is never let through: with replays on, the backend
		// would launch the configured player on the seeded row. It answers
		// as the backend does when that player will not start.
		if (p === '/api/play/external' || p === '/api/play/syncplay') {
			const which = p === '/api/play/external' ? 'player' : 'syncplay';
			return answer(r, {
				status: 500,
				contentType: 'application/json',
				body: JSON.stringify({
					kind: `${which}_spawn_failed`,
					key: `error.${which}.spawn_failed`,
					binary: which === 'player' ? 'mpv' : 'syncplay'
				})
			});
		}
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, ...settings });
		// The hero's pick is the backend's own, made from the stubbed list.
		if (p === '/api/home/hero') return r.continue();
		// Where the session's stream came from, for a debug build's player
		// label: the backend's, read off the session the seeded row opened,
		// for a spec that asks; otherwise answered as below, and no label
		// is drawn.
		if (p === '/api/play/source' && source) return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j(topRated);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') {
			homeAsked?.();
			return j(history);
		}
		if (p === '/api/watched-at') return j({ [history[0].id]: 1_700_000_000 });
		if (p.startsWith('/api/allmanga-kitsu-map/')) {
			return j(p.includes(history[0].id) ? match.id : null);
		}
		if (p.startsWith('/api/kitsu/anime/')) return j(match);
		if (p.startsWith('/api/kitsu/episodes/')) return j([episodeShown]);
		if (p === '/api/kitsu/search') return j([]);
		if (p === '/api/availability') {
			return j({
				available: true,
				episode_count: match.episode_count,
				extra_episodes: []
			});
		}
		// The backend answers skip times with a list, empty when it knows
		// none; the page reads it as one once the length is known.
		if (p.startsWith('/api/aniskip/')) return j([]);
		return j(null);
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
	return { seeded, episode: playEpisode, marked };
}

/**
 * Clicks the Continue card and waits for the player's page. The strip
 * is found by its name in any of the app's four locales.
 */
export async function playFromContinue(page: Page, play: RealPlay): Promise<void> {
	const strip = page.getByRole('region', {
		name: /continue watching|continuar assistindo|seguir viendo|продолжить просмотр/i
	});
	const card = strip.getByRole('button').first();
	await expect(card).toContainText(String(play.episode), { timeout: 30_000 });
	await card.click();
	await page.waitForURL(/\/play\//, { timeout: 30_000 });
	expect(play.seeded.length, 'the click asked the backend to play the card').toBeGreaterThan(0);
	// The session is the backend's replay of the seeded row: a session
	// it opened any other way would carry no cache_hit.
	expect(
		new URL(page.url()).searchParams.get('cache_hit'),
		'the backend played the card from the seeded row'
	).toBe('1');
	// The player opened on the play, so its watch is recorded: the page
	// that opened it reads the play page's report that it rendered for
	// the session ($lib/play/player-shown) once the navigation settled.
	await expect
		.poll(() => play.marked, { message: 'the watch recorded once the player opened' })
		.toEqual([String(play.episode)]);
}

/** A host for the e2e clip (fixtures/mp4/clip.mp4), answering byte
 *  ranges at once, standing in for a provider's CDN. */
export async function clipServer(): Promise<{ origin: string; close: () => void }> {
	const body = fs.readFileSync(path.join(__dirname, 'fixtures', 'mp4', 'clip.mp4'));
	const server = http.createServer((req, res) => {
		const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
		const start = range ? Number(range[1]) : 0;
		const end = range?.[2] ? Number(range[2]) : body.length - 1;
		res.writeHead(range ? 206 : 200, {
			'content-type': 'video/mp4',
			'content-length': end - start + 1,
			'accept-ranges': 'bytes',
			...(range ? { 'content-range': `bytes ${start}-${end}/${body.length}` } : {})
		});
		if (req.method === 'HEAD') res.end();
		else res.end(body.subarray(start, end + 1));
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}
