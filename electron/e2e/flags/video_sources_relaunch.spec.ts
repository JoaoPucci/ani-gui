/**
 * The video sources' rollout switch flipped between launches of one
 * profile, on the packaged app.
 *
 * The switch is decided once per launch, from the signed flags file the
 * launch finds (flags-file.ts), so a viewer meets a change of it only
 * as a relaunch over everything the launches before kept: the history,
 * the copy and caption choices, what the sources found. Each other flag
 * spec starts every launch on a fresh profile; this one launches the
 * app four times on one, off → on → off → on, and holds what each
 * launch shows to the state it is in, and nothing to the launch before:
 *
 * - Home has exactly one Continue card for the show, naming the episode
 *   after the latest watch, whichever launch wrote it.
 * - The show's page names the same episode on its Play, and shows the
 *   version a play naming none plays in that state — Uncensored off,
 *   Standard on, for a viewer who never picked one (docs/sources.md,
 *   "A play") — until one is
 *   chosen. Uncensored chosen in the second launch, switch on, is still
 *   the one shown in the launches after it. In the third, switch off,
 *   Standard and then Uncensored again are chosen: Uncensored, the last
 *   pick, is the one the fourth shows and names. With the switch off a
 *   play names no version for it, which plays the uncensored copy, so
 *   the listing is not cached under a second key.
 * - The card plays the way the launch's state plays. Off, it is the
 *   released play: the backend replays the row the spec seeds for it,
 *   naming a clip the spec serves itself, the player opens, its Next
 *   names the episode after, the episode is watched to its end and its
 *   watch reaches the history. On, it is the sources' play, by the
 *   show's Kitsu entry, naming no version unless one was chosen: no
 *   source can be reached from a test launch, so the backend answers
 *   that the episode cannot be played right now, which is the sources'
 *   answer and not the released one's.
 * - The caption choice kept for the show (Off, put in the page's
 *   storage in the first launch, as the player keeps a pick) is named
 *   by every launch's play.
 * - What the sources found (a file kept as holding two episodes) is
 *   still kept after a launch with the switch off; the row a play with
 *   the switch on keeps of its stream is not replayed by one.
 *
 * A switch-on play cannot be served here, so what one watched to its
 * end leaves is put in place by hand. In the second launch, the place
 * kept for the episode is dropped: the card's click marked it started
 * before its play was refused, and a watch to its end leaves no such
 * mark. Once that launch has stopped, its watch is written to the
 * history file, filed under the show's Kitsu entry (`kitsu:<id>`, as
 * the backend's
 * `with_the_switch_on_a_play_is_served_by_the_first_source_and_kept_under_its_kitsu_entry`
 * holds it). The rollback of the history itself is held by the
 * backend's `api/play_routes_rollback_test.rs`; this file holds what
 * the pages show over it.
 *
 * The history, its watched-at stamps, the settings, the steps, the
 * show's page's resume and the plays a click starts go to the backend;
 * the show, its episodes, schedule and check are stubbed, as the
 * backend is kept off the network (launch.ts), and so are the warms of
 * the next episode, which have no row to replay and no site to reach.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from '../flags-file';
import { appInfo, continueKitsuMatch } from '../fixtures/kitsu';
import {
	appWindow,
	groupsLeft,
	launchPackagedApp,
	packagedBinary,
	profileWriters,
	removeAfterExit,
	routerReady,
	stopApp
} from '../launch';
import { clipServer } from '../real-play';
import { answer } from '../stubs';
import {
	REPLAY_CONFIG,
	metadataDb,
	replayKey,
	replayRow,
	seedReplay
} from '../../lib/e2e-replay.cjs';

const FLAG = 'video_sources';
const KITSU_ID = '4021';
const TITLE = 'Relaunch Test Show';
const SHOW = {
	...continueKitsuMatch,
	id: KITSU_ID,
	slug: 'relaunch-test-show',
	canonical_title: TITLE,
	english_title: TITLE,
	titles: { en_jp: TITLE },
	episode_count: 12
};
/** The walked listing's key for the show's uncensored copy, the one a
 *  released play naming no version plays: the key the replayed row
 *  names (fixtures/replay-row.json), so a released watch lands on the
 *  row the released version wrote. */
const RELEASED_KEY = 'hianime:e2e-replay-show-1';
const TWO_VERSIONS = [
	{ kind: 'uncensored', show_key: RELEASED_KEY },
	{ kind: 'standard', show_key: 'hianime:relaunch-test-show-9' }
];
const SOURCES = ['megaplay', 'zokoanime', 'hianime'];
/** The episode whose file the sources keep as holding it and the next. */
const JOINED_FROM = 9;
/** The episode a switch-on play's kept row is seeded for. */
const KEPT_EPISODE = 11;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const stateDir = (profile: string) => path.join(profile, 'state', 'ani-gui');
const historyFile = (profile: string) => path.join(stateDir(profile), 'history');

/** A scratch profile with replays on and the released version's one
 *  row for the show: episode 1, recorded with its Kitsu entry. */
function newProfile(): string {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-relaunch-'));
	const config = path.join(profile, 'config', 'ani-gui');
	fs.mkdirSync(config, { recursive: true });
	fs.writeFileSync(
		path.join(config, 'config.toml'),
		`locale = "en"\nuse_custom_player_controls = true\n${REPLAY_CONFIG}`
	);
	fs.mkdirSync(stateDir(profile), { recursive: true });
	fs.writeFileSync(
		historyFile(profile),
		`1\t${RELEASED_KEY}\t${TITLE}\tep:own\t${Date.now() - 86_400_000}\tkitsu:${KITSU_ID}\n`
	);
	return profile;
}

function envOf(profile: string): Record<string, string> {
	return {
		...(process.env as Record<string, string>),
		HOME: profile,
		XDG_STATE_HOME: path.join(profile, 'state'),
		XDG_CONFIG_HOME: path.join(profile, 'config'),
		XDG_CACHE_HOME: path.join(profile, 'cache'),
		XDG_DATA_HOME: path.join(profile, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
}

interface Launched {
	app: ElectronApplication;
	page: Page;
	/** The first page the window opened on: Home. */
	first: string;
}

/** Launch the app on `profile` with the switch on or withdrawn: a flags
 *  file signed by the test-run key, or none. */
async function launch(profile: string, on: boolean): Promise<Launched> {
	const flags = path.join(profile, 'flags.json');
	fs.rmSync(flags, { force: true });
	fs.rmSync(`${flags}.minisig`, { force: true });
	const flagsFile = on ? writeFlagsFile(profile, { [FLAG]: true }, 'test-run key') : undefined;
	const app = await launchPackagedApp(envOf(profile), {
		profile,
		keepProfile: true,
		...(flagsFile ? { flagsFile } : {})
	});
	const page = await appWindow(app);
	await routerReady(app, page);
	await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ [FLAG]: on });
	await page.waitForURL((u) => u.protocol !== 'about:');
	return { app, page, first: page.url() };
}

/** Stops the app and waits for whatever it started to stop writing to
 *  the profile, so the next launch meets none of it. */
async function stop({ app }: Launched): Promise<void> {
	const writers = profileWriters(app.process().pid ?? 0);
	await stopApp(app);
	expect(await groupsLeft(writers), 'the last launch still running').toEqual([]);
}

/** What one launch's pages asked and were told. */
interface Asked {
	/** Every play a click started (no warm), by its query. */
	plays: URLSearchParams[];
	/** Each episode a watch was recorded for. */
	marked: string[];
}

/** Answers the show, its episodes, schedule and check with stubs, and
 *  whatever else would have the backend ask Kitsu, AniList or a site,
 *  and lets everything else through to the backend. A play of `replayed`,
 *  in a launch with the switch off, reads a row seeded for it naming
 *  the clip at `clip`. */
async function routeShow(
	page: Page,
	profile: string,
	{ clip, replayed }: { clip: string; replayed: number | null }
): Promise<Asked> {
	const db = metadataDb(path.join(profile, 'cache'));
	const asked: Asked = { plays: [], marked: [] };
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/play/stream') {
			if (u.searchParams.has('prefetch')) return answer(r, { status: 503 });
			asked.plays.push(u.searchParams);
			if (replayed !== null && u.searchParams.get('episode') === String(replayed)) {
				seedReplay(
					db,
					replayKey(u.searchParams),
					replayRow({ upstreamUrl: clip, mediaKind: 'mp4', episode: replayed })
				);
			}
			return r.continue();
		}
		if (p === '/api/play') {
			// The warm the player sends for the next episode: no row to
			// replay, and no site to reach.
			const body = JSON.parse(r.request().postData() ?? '{}') as { prefetch?: unknown };
			if (body.prefetch === true) return answer(r, { status: 503 });
			return r.continue();
		}
		if (p === '/api/play/mark-watched') {
			const body = JSON.parse(r.request().postData() ?? '{}') as { episode?: unknown };
			asked.marked.push(String(body.episode ?? ''));
			return r.continue();
		}
		if (p === '/api/play/external' || p === '/api/play/syncplay') {
			return answer(r, { status: 500 });
		}
		if (p === '/api/app-info') return j(appInfo);
		if (p.startsWith('/api/kitsu/anime/')) return j(SHOW);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p.startsWith('/api/kitsu/airing/')) {
			return j({ aired: 12, next_episode: null, next_airing_at: null, upcoming: [] });
		}
		if (p === '/api/kitsu/trending-anilist' || p === '/api/kitsu/top-rated') return j([]);
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/kitsu/')) return j(null);
		if (p.startsWith('/api/watch-order/')) return j(null);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p.startsWith('/api/aniskip/')) return j([]);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 12, extra_episodes: [], versions: TWO_VERSIONS });
		}
		return r.continue();
	});
	return asked;
}

/** Mounts the first page again, so it asks through the routes in place
 *  now, and waits for Home's Continue strip. */
async function home({ page, first }: Launched) {
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(first, { waitUntil: 'domcontentloaded' });
}

const strip = (page: Page) => page.getByRole('region', { name: /continue watching/i });
/** The show's Continue cards: the card's own button, which shows the
 *  title, not the one that removes it from history, which only names it. */
const cards = (page: Page) =>
	strip(page)
		.getByRole('button', { name: new RegExp(TITLE) })
		.filter({ hasText: TITLE });

/** Home's Continue cards for the show: exactly one, naming `episode`. */
async function expectOneCard(page: Page, episode: number) {
	await expect(cards(page)).toHaveCount(1, { timeout: 30_000 });
	await expect(cards(page)).toContainText(new RegExp(`EP\\s*${episode}\\b`), { timeout: 30_000 });
}

/** Opens the show's page from Home, as a link does. */
async function openShow(page: Page) {
	await page.evaluate((href) => {
		const a = document.createElement('a');
		a.href = href;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, `/anime/${KITSU_ID}`);
}

const versionGroup = (page: Page) =>
	page.getByRole('radiogroup', { name: 'Which version to play' });
const playAction = (page: Page) => page.locator('.actions button.btn-glass');

/** The version picks the page keeps, `[kitsuId, kind]` each. */
function versionPicks(page: Page): Promise<unknown> {
	return page.evaluate(() => JSON.parse(localStorage.getItem('ani-gui.version-choices') ?? '[]'));
}

/** Chooses `version` on the show's page, and waits for it shown. */
async function choose(page: Page, version: string) {
	await versionGroup(page).getByRole('radio', { name: version, exact: true }).click();
	await expect(versionGroup(page).getByRole('radio', { checked: true })).toHaveText(version);
}

/** The show's page: the version shown selected, and the episode its
 *  Play names. */
async function expectShowPage(
	page: Page,
	{ version, episode }: { version: string; episode: number }
) {
	await openShow(page);
	await expect(versionGroup(page)).toBeVisible({ timeout: 15_000 });
	await expect(versionGroup(page).getByRole('radio', { checked: true })).toHaveText(version);
	await expect(playAction(page)).toBeEnabled({ timeout: 15_000 });
	await expect(playAction(page)).toContainText(new RegExp(`\\b${episode}\\b`));
}

/** Clicks the show's Continue card and returns the play it asked for. */
async function playCard(page: Page, asked: Asked): Promise<URLSearchParams> {
	const before = asked.plays.length;
	await cards(page).click();
	await expect.poll(() => asked.plays.length, { timeout: 30_000 }).toBeGreaterThan(before);
	return asked.plays[before];
}

/** The released play opened the player on the backend's replay of the
 *  row seeded for `episode`, and the watch was recorded. */
async function expectReplayed(page: Page, asked: Asked, episode: number) {
	await page.waitForURL(/\/play\//, { timeout: 30_000 });
	expect(
		new URL(page.url()).searchParams.get('cache_hit'),
		'the backend replayed the seeded row'
	).toBe('1');
	await expect.poll(() => asked.marked, { timeout: 30_000 }).toEqual([String(episode)]);
}

/** Plays the episode the player opened on to its end, as a viewer who
 *  watched it all does: once it is playing, the spec moves to its last
 *  moment and waits for the element to end, then for the player to
 *  forget the place it kept for `episode`, so Continue goes on to the
 *  next one. */
async function watchToTheEnd(page: Page, episode: number) {
	const video = '.player-video-slot video';
	await page.waitForFunction(
		(sel) => {
			const v = document.querySelector<HTMLVideoElement>(sel);
			return v !== null && !v.paused && v.currentTime > 0;
		},
		video,
		{ timeout: 30_000 }
	);
	await page.evaluate((sel) => {
		const v = document.querySelector<HTMLVideoElement>(sel);
		if (v) v.currentTime = Math.max(0, v.duration - 0.2);
	}, video);
	await page.waitForFunction(
		(sel) => document.querySelector<HTMLVideoElement>(sel)?.ended === true,
		video,
		{ timeout: 30_000 }
	);
	await expect
		.poll(
			() =>
				page.evaluate(
					(key) =>
						(
							JSON.parse(localStorage.getItem('ani-gui.watch-positions') ?? '[]') as unknown[][]
						).some((entry) => entry[0] === key),
					`${KITSU_ID}:${episode}`
				),
			{ message: 'the place kept for the episode watched to its end', timeout: 15_000 }
		)
		.toBe(false);
}

/** The player's Next names episode `episode`: where the steps the
 *  backend answers for the launch's state go. */
async function expectNext(page: Page, episode: number) {
	await expect(page.getByRole('button', { name: 'Next episode', exact: true })).toContainText(
		`Ep ${episode}`,
		{
			timeout: 15_000
		}
	);
}

/** The sources' answer to a play no source could be asked for. */
const NOT_NOW = "This episode can't be played right now. Try again in a few minutes.";

/** The play the card asked for, as the launch's state plays it. */
function expectAsked(
	played: URLSearchParams,
	{ episode, version }: { episode: number; version: string | null }
) {
	expect(played.get('kitsu_id')).toBe(KITSU_ID);
	expect(played.get('episode')).toBe(String(episode));
	expect(played.get('version')).toBe(version);
	expect(played.get('caption'), 'the caption choice kept for the show').toBe('off');
	expect(played.has('guess_row')).toBe(false);
}

/** The history file's rows, as `<id> <episode>`. */
function historyRows(profile: string): string[] {
	return fs
		.readFileSync(historyFile(profile), 'utf8')
		.split('\n')
		.filter(Boolean)
		.map((line) => {
			const [episode, id] = line.split('\t');
			return `${id} ${episode}`;
		})
		.sort();
}

/** Keeps, for every source, the show's file for JOINED_FROM as holding
 *  it and the next, as a play with the switch on that found it does
 *  (flags/video_sources_switch.spec.ts). */
function seedJoinedFile(profile: string) {
	const db = metadataDb(path.join(profile, 'cache'));
	const joined = [{ first: JOINED_FROM, last: JOINED_FROM + 1, secs: 2868, split: 1440 }];
	for (const source of SOURCES) {
		seedReplay(db, joinedKey(source), joined);
	}
}

const joinedKey = (source: string) => `source-joined:v1:${source}:sub::${KITSU_ID}`;

/** The cache rows kept under `key`, read with Node's SQLite. */
function keptRows(profile: string, keys: string[]): string[] {
	const { DatabaseSync } = require('node:sqlite') as typeof import('node:sqlite');
	const conn = new DatabaseSync(metadataDb(path.join(profile, 'cache')));
	try {
		const read = conn.prepare('SELECT key FROM meta_cache WHERE key = ?');
		return keys.filter((key) => read.get(key) !== undefined);
	} finally {
		conn.close();
	}
}

/** A play of KEPT_EPISODE by the show's Kitsu entry, as a page asks it. */
const KEPT_PLAY = {
	title: TITLE,
	mode: 'sub',
	episode: String(KEPT_EPISODE),
	episode_count: 12,
	kitsu_id: KITSU_ID
};

/** The row a play of KEPT_PLAY with the switch on keeps of its stream:
 *  filed under the show's Kitsu entry, served by a source
 *  (backend/src/commands/play_sources_kept.rs kept_row), naming a
 *  stream that answers. */
function seedSourcesKeptRow(profile: string, clip: string) {
	seedReplay(metadataDb(path.join(profile, 'cache')), replayKey(KEPT_PLAY), {
		...replayRow({ upstreamUrl: clip, mediaKind: 'mp4', episode: KEPT_EPISODE }),
		show_id: `kitsu:${KITSU_ID}`,
		show_title: TITLE,
		origin: { site: 'megaplay', server: 'HD-1', host: 'megaplay.buzz' }
	});
}

/** What the backend answers a play of KEPT_PLAY, asked directly. */
async function playKept(page: Page): Promise<{ status: number; body: unknown }> {
	const bridge = await page.evaluate(() => ({
		apiBase: window.aniGui?.apiBase,
		secret: window.aniGui?.internalSecret
	}));
	const response = await fetch(`${bridge.apiBase}/api/play`, {
		method: 'POST',
		headers: {
			'x-ani-gui-internal-secret': bridge.secret ?? '',
			'content-type': 'application/json'
		},
		body: JSON.stringify(KEPT_PLAY)
	});
	const text = await response.text();
	let body: unknown = text;
	try {
		body = JSON.parse(text);
	} catch {
		// Not JSON: compared as the text it is.
	}
	return { status: response.status, body };
}

/** Drops the place kept for `episode`, as a play of it watched to its
 *  end does: the card's click marked it started before the play was
 *  asked for, and the refused play left the mark. */
async function forgetStartedMark(page: Page, episode: number) {
	await page.evaluate((key) => {
		const kept = JSON.parse(localStorage.getItem('ani-gui.watch-positions') ?? '[]') as unknown[][];
		localStorage.setItem(
			'ani-gui.watch-positions',
			JSON.stringify(kept.filter((entry) => entry[0] !== key))
		);
	}, `${KITSU_ID}:${episode}`);
}

/** Writes the watch of `episode` a play with the switch on records,
 *  filed under the show's Kitsu entry, now. Written with no app
 *  running on the profile. */
function recordSwitchOnWatch(profile: string, episode: number) {
	fs.appendFileSync(
		historyFile(profile),
		`${episode}\tkitsu:${KITSU_ID}\t${TITLE}\tep:own\t${Date.now()}\tkitsu:${KITSU_ID}\n`
	);
}

test('the switch flipped across four launches of one profile', async () => {
	test.setTimeout(300_000);
	const host = await clipServer();
	const clip = `${host.origin}/clip.mp4`;
	const profile = newProfile();
	let running: Launched | null = null;
	try {
		// 1. Off, over the released version's row at episode 1, with
		// captions turned off for the show. Nothing chosen of its
		// versions: Uncensored, as released.
		running = await launch(profile, false);
		let asked = await routeShow(running.page, profile, { clip, replayed: 2 });
		await home(running);
		await expectOneCard(running.page, 2);
		await running.page.evaluate(
			(id) => localStorage.setItem('ani-gui.caption-choices', JSON.stringify([[id, 'off']])),
			KITSU_ID
		);
		await expectShowPage(running.page, { version: 'Uncensored', episode: 2 });
		await home(running);
		expectAsked(await playCard(running.page, asked), { episode: 2, version: null });
		await expectReplayed(running.page, asked, 2);
		await expectNext(running.page, 3);
		await watchToTheEnd(running.page, 2);
		await expect.poll(() => historyRows(profile)).toEqual([`${RELEASED_KEY} 2`]);
		await stop(running);
		running = null;

		// 2. On. The same one card, at 3; Standard, the default with the
		// switch on for a viewer who never picked a version;
		// the play is the sources', which cannot be served here. Then
		// Uncensored is chosen.
		running = await launch(profile, true);
		asked = await routeShow(running.page, profile, { clip, replayed: null });
		await home(running);
		await expectOneCard(running.page, 3);
		await expectShowPage(running.page, { version: 'Standard', episode: 3 });
		await home(running);
		expectAsked(await playCard(running.page, asked), { episode: 3, version: null });
		await expect(running.page.getByText(NOT_NOW).first()).toBeVisible({ timeout: 30_000 });
		await expectShowPage(running.page, { version: 'Standard', episode: 3 });
		await choose(running.page, 'Uncensored');
		seedJoinedFile(profile);
		seedSourcesKeptRow(profile, clip);
		await forgetStartedMark(running.page, 3);
		await stop(running);
		running = null;
		// The watch of 3 the sources' play would have recorded.
		recordSwitchOnWatch(profile, 3);

		// 3. Off again. One card, at 4, from the row filed under the Kitsu
		// entry; the choice made with the switch on stands. Standard and
		// then Uncensored again are chosen, and the card plays the
		// released way, naming no version for Uncensored. The sources'
		// kept row is not replayed, and what they found is still kept.
		running = await launch(profile, false);
		asked = await routeShow(running.page, profile, { clip, replayed: 4 });
		await home(running);
		await expectOneCard(running.page, 4);
		await expectShowPage(running.page, { version: 'Uncensored', episode: 4 });
		// With the switch off a kept Uncensored shows as nothing kept
		// does: the pick from launch 2 is read from the page's storage.
		expect(await versionPicks(running.page)).toEqual([[KITSU_ID, 'uncensored']]);
		await choose(running.page, 'Standard');
		await choose(running.page, 'Uncensored');
		await home(running);
		expectAsked(await playCard(running.page, asked), { episode: 4, version: null });
		await expectReplayed(running.page, asked, 4);
		await expectNext(running.page, 5);
		await watchToTheEnd(running.page, 4);
		await expect
			.poll(() => historyRows(profile))
			.toEqual([`${RELEASED_KEY} 4`, `kitsu:${KITSU_ID} 3`].sort());
		expect(await playKept(running.page)).toEqual({
			status: 503,
			body: { key: 'error.network.unreachable', kind: 'network' }
		});
		// The play met the kept row and refused it: it is gone.
		expect(keptRows(profile, [replayKey(KEPT_PLAY)])).toEqual([]);
		await stop(running);
		running = null;
		expect(keptRows(profile, SOURCES.map(joinedKey))).toEqual(SOURCES.map(joinedKey));

		// 4. On again: one episode on, Uncensored, the last pick, shown and
		// named.
		running = await launch(profile, true);
		asked = await routeShow(running.page, profile, { clip, replayed: null });
		await home(running);
		await expectOneCard(running.page, 5);
		await expectShowPage(running.page, { version: 'Uncensored', episode: 5 });
		await home(running);
		expectAsked(await playCard(running.page, asked), { episode: 5, version: 'uncensored' });
		await expect(running.page.getByText(NOT_NOW).first()).toBeVisible({ timeout: 30_000 });
		await stop(running);
		running = null;
		expect(historyRows(profile)).toEqual([`${RELEASED_KEY} 4`, `kitsu:${KITSU_ID} 3`].sort());
	} finally {
		host.close();
		if (running) await stopApp(running.app);
		removeAfterExit(profile);
	}
});
