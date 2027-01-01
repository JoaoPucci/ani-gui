/**
 * "Switch to it now" across a file that holds two episodes, in each
 * state of the video sources' rollout switch, on the packaged app.
 *
 * The player of a guessed Continue session asks whether the show is the
 * one meant; "No" opens the picker, and a pick of another show can be
 * switched to at once. Where the pick opens is the backend's answer
 * (`POST /api/history/switch-episode`, backend/src/commands/
 * switch_episode.rs), let through to it here: it reads the history file
 * and, with the switch on, the files the pick's sources keep as holding
 * two episodes (`source-joined:v1:`, seeded in the profile's cache for
 * every source, as joined.spec does). Everything else the pages ask is
 * stubbed as in real-play.ts, and the card's session is a guess as in
 * the player walk of focus-rings.ts (player-focus-rings.spec.ts).
 *
 * The card plays episode 6. Two cases:
 *
 * - The pick's own history is at 7, its last episode, and its sources
 *   keep 6's file as holding 6 and 7. The switch names 7 in both states;
 *   on, it opens 6's file at the place, as Continue does.
 * - The pick has no history, and its sources keep 5's file as holding 5
 *   and 6. The switch keeps the card's 6 in both states; on, it opens 5's
 *   file at the place.
 *
 * The pick's play is recorded and answered as a site that cannot be
 * reached: what is under test is which episode, and which place, it
 * asks. Off, the play asks the episode alone, as before the switch
 * existed.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from '../flags-file';
import { continueHistory, continueKitsuMatch } from '../fixtures/kitsu';
import { appWindow, cardLinesAnswer, launchPackagedApp, packagedBinary, stopApp } from '../launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from '../real-play';
import { answer } from '../stubs';
import { metadataDb, seedReplay } from '../../lib/e2e-replay.cjs';

const FLAG = 'video_sources';
const SOURCES = ['megaplay', 'zokoanime', 'hianime'];
const clip = path.join(__dirname, '..', 'fixtures', 'mp4', 'clip.mp4');
const settings = { locale: 'en', use_custom_player_controls: true };
const CARD = continueHistory[0].id;
const PICK_ID = '4013';
const PICK_TITLE = 'Switch Pick Show';
/** Where the later episode a kept file holds begins, in seconds. */
const SPLIT = 1440;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Launch the app on a scratch profile with replays on, the switch in
 *  the state `on` names, and check the window was opened with it. */
async function launch(on: boolean): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-switch-'));
	writeReplayConfig(profile);
	const flagsFile = on ? writeFlagsFile(profile, { [FLAG]: true }, 'test-run key') : undefined;
	const app = await launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			HOME: profile,
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile, ...(flagsFile ? { flagsFile } : {}) }
	);
	const page = await appWindow(app);
	await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ [FLAG]: on });
	return { app, page, profile };
}

/** Keeps the pick's file for `first` as holding `first` and the episode
 *  after it, for every source, as a play that found it would. */
function seedJoinedFile(profile: string, first: number) {
	const db = metadataDb(path.join(profile, 'cache'));
	const joined = [{ first, last: first + 1, secs: 2868, split: SPLIT }];
	for (const source of SOURCES) {
		seedReplay(db, `source-joined:v1:${source}:sub::${PICK_ID}`, joined);
	}
}

/** Writes the pick's own row, at `episode` by the app's own number, in
 *  the history file the backend reads (backend/src/history/mod.rs). */
function seedPickHistory(profile: string, episode: number) {
	const state = path.join(profile, 'state', 'ani-gui');
	fs.mkdirSync(state, { recursive: true });
	fs.writeFileSync(
		path.join(state, 'history'),
		`${episode}\tlisting:switch-pick-show-77\t${PICK_TITLE}\tep:own\tkitsu:${PICK_ID}\n`
	);
}

/** A host for the clip, answering byte ranges at once. */
async function clipServer(): Promise<{ origin: string; close: () => void }> {
	const body = fs.readFileSync(clip);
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

/** Mounts the first page again, so it asks through the stubs in place
 *  now (see home-continue.spec.ts). */
async function remount(page: Page) {
	const url = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(url, { waitUntil: 'domcontentloaded' });
}

type Asked = { episode: string | null; place: string | null };

/** Over real-play.ts's stubs: the card's show is a guess, the picker
 *  offers the pick, its link is saved, the switch is the backend's own,
 *  and the pick's play is recorded and answered as a site that cannot
 *  be reached. */
async function routeSwitch(page: Page, episodeCount: number): Promise<{ plays: Asked[]; switches: unknown[] }> {
	const pick = {
		...continueKitsuMatch,
		id: PICK_ID,
		slug: 'switch-pick-show',
		canonical_title: PICK_TITLE,
		titles: { en: PICK_TITLE },
		episode_count: episodeCount
	};
	const plays: Asked[] = [];
	const switches: unknown[] = [];
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/play/stream' && u.searchParams.get('kitsu_id') === PICK_ID) {
			plays.push({ episode: u.searchParams.get('episode'), place: u.searchParams.get('place') });
			return answer(r, {
				status: 503,
				contentType: 'application/json',
				body: JSON.stringify({ key: 'error.network.unreachable', kind: 'network' })
			});
		}
		if (p === '/api/history/switch-episode') {
			switches.push(r.request().postDataJSON());
			return r.continue();
		}
		if (p === '/api/history/link-verdict') return j({ offer: 'guess', kept: false });
		if (p === '/api/history/link-group') return j([CARD]);
		if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
		if (p === '/api/history/link-candidates') {
			return j([
				{ ref: continueKitsuMatch, current: true, warnings: [] },
				{ ref: pick, current: false, warnings: [] }
			]);
		}
		if (p === '/api/history/link') {
			return j({
				kitsu_id: PICK_ID,
				linked: [{ row: CARD, previous: continueKitsuMatch.id, ep_no: '5', watched_at: null }]
			});
		}
		if (p === `/api/kitsu/anime/${PICK_ID}`) return j(pick);
		// A mapping no play stored: the card's show is a guess.
		if (p.endsWith('/played')) return j(null);
		return r.fallback();
	});
	return { plays, switches };
}

/** Plays the card, says it is not the show, picks the pick and
 *  switches to it now. */
async function switchToPick(page: Page, play: Awaited<ReturnType<typeof routeRealPlay>>) {
	await playFromContinue(page, play);
	const slip = page.locator('.guess-slip');
	await slip.getByRole('button', { name: 'No', exact: true }).click({ timeout: 30_000 });
	const dialog = page.getByRole('dialog');
	await dialog.getByRole('button', { name: new RegExp(PICK_TITLE) }).click({ timeout: 15_000 });
	const now = dialog.getByRole('button', { name: 'Switch to it now' });
	await expect(now).toBeEnabled({ timeout: 15_000 });
	await now.click();
}

const cases = [
	{
		name: "the pick's own place at its last episode",
		episodeCount: 7,
		ownAt: 7 as number | null,
		joinedFrom: 6,
		off: { episode: '7', place: null },
		on: { episode: '6', place: '7' }
	},
	{
		name: "the card's episode, inside a file of the pick's earlier one",
		episodeCount: 12,
		ownAt: null,
		joinedFrom: 5,
		off: { episode: '6', place: null },
		on: { episode: '5', place: '6' }
	}
];

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';
	for (const c of cases) {
		test(`${FLAG} ${state}: switching to a pick opens ${c.name}`, async () => {
			test.setTimeout(150_000);
			const host = await clipServer();
			const { app, page, profile } = await launch(on);
			try {
				seedJoinedFile(profile, c.joinedFrom);
				if (c.ownAt !== null) seedPickHistory(profile, c.ownAt);
				const play = await routeRealPlay(page, {
					profile,
					settings,
					stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
				});
				const asked = await routeSwitch(page, c.episodeCount);
				await remount(page);
				await switchToPick(page, play);
				await expect.poll(() => asked.plays.length, { timeout: 30_000 }).toBeGreaterThan(0);
				expect(asked.switches.at(-1), 'the switch was asked of the backend').toMatchObject({
					card: CARD,
					pick: PICK_ID,
					episode: 6,
					mode: 'sub'
				});
				expect(asked.plays[0]).toEqual(on ? c.on : c.off);
			} finally {
				host.close();
				await stopApp(app);
			}
		});
	}
}
