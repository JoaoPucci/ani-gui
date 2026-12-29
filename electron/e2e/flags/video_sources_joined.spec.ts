/**
 * Continue beside a file that holds two episodes, in each state of the
 * video sources' rollout switch, on the packaged app.
 *
 * A source keeps such a file per show and audio, once a play found it
 * (backend/src/sources/joins.rs). The profile's cache is seeded with
 * one: show 9001's file for episode 6 holds 6 and 7, kept for every
 * source, and the history says 6 was watched to its end. The show
 * page's Continue button is the backend's steps route's answer, asked
 * naming the show and its audio. Finishing a file that holds 7 records
 * 7, so a history at 6 says the file watched held 6 alone: with the
 * switch on the route reads the kept file and still goes on to 7, as
 * with it off, where it reads nothing. A history at the extra 6.5, a
 * file of its own listed beside the file of 6 and 7, goes past that
 * file to 8 with the switch on, since from an episode no kept file
 * holds a step does not land inside one, and to 7 with it off.
 *
 * The show page is where this is held. The steps route reads kept
 * files only for an ask naming a Kitsu id, and with the switch on a play
 * naming one is the sources', served only by sites a launch stands in
 * (sources-play.ts): auto-play across such a file with the switch on is
 * held that way by flags/video_sources_joined_play.spec.ts, and the
 * player's Next and auto-play in each state against a stubbed backend
 * by frontend/tests/acceptance/joined-episodes.test.ts.
 *
 * Everything else is as flags/video_sources_steps.spec.ts has it: the
 * steps route is the backend's own, and the pages' other requests are
 * stubbed as in real-play.ts.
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
import { continueHistory, continueKitsuEpisode6, continueKitsuMatch } from '../fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from '../launch';
import { routeRealPlay, writeReplayConfig } from '../real-play';
import { answer } from '../stubs';
import { metadataDb, seedReplay } from '../../lib/e2e-replay.cjs';

const FLAG = 'video_sources';
const SHOW_ID = '9001';
const SOURCES = ['megaplay', 'zokoanime', 'hianime'];
const settings = { locale: 'en', use_custom_player_controls: true };
const show = { ...continueKitsuMatch, id: SHOW_ID };

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Launch the app on a scratch profile with the switch in the state
 *  `on` names, and check the window was opened with it. */
async function launch(
	on: boolean
): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-joined-'));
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

/** Keeps show 9001's file for episode 6 as holding 6 and 7, for every
 *  source, as a play that found it would (`source-joined:v1:`). */
function seedJoinedFile(profile: string) {
	const db = metadataDb(path.join(profile, 'cache'));
	const joined = [{ first: 6, last: 7, secs: 2868, split: 1440 }];
	for (const source of SOURCES) {
		seedReplay(db, `source-joined:v1:${source}:sub::${SHOW_ID}`, joined);
	}
}

/** The show's check as the backend answers it in each state: off, the
 *  released answer; on, the sources' offer, which lists the file. An
 *  extra 6.5 is listed beside it. */
function checked(on: boolean) {
	const released = { available: true, episode_count: 12, extra_episodes: ['6.5'] };
	if (!on) return released;
	return {
		...released,
		known_upto: 12,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: 'r12',
		joined: [{ first: 6, last: 7, secs: 2868 }]
	};
}

/** Over real-play.ts's stubs: the show's check in `on`'s shape, and the
 *  history row saying episode `watched` was watched to its end. */
async function routeShow(page: Page, on: boolean, watched = '6') {
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/availability') return j(checked(on));
		if (p === `/api/history/by-kitsu/${SHOW_ID}`) {
			return j({ ...continueHistory[0], ep_no: watched, kitsu_id: SHOW_ID });
		}
		return r.fallback();
	});
}

/** Navigates inside the app, as a link the reader follows would. */
async function follow(page: Page, href: string) {
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
}

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';
	const after = 7;

	test(`${FLAG} ${state}: Continue after episode 6 finished goes to 7 beside a file holding 6 and 7`, async () => {
		test.setTimeout(120_000);
		const { app, page, profile } = await launch(on);
		try {
			seedJoinedFile(profile);
			await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: 'http://127.0.0.1:9/clip.mp4', mediaKind: 'mp4' },
				show: { match: show, episode: continueKitsuEpisode6 }
			});
			await routeShow(page, on);
			await follow(page, `/anime/${SHOW_ID}`);
			await expect(page.getByRole('button', { name: `Continue · Episode ${after}` })).toBeVisible({
				timeout: 30_000
			});
		} finally {
			await stopApp(app);
		}
	});

	// The extra 6.5 is a file of its own beside the file of 6 and 7. On
	// from it is 7, inside the file: with the switch on
	// Continue goes past the file, to 8; with it off, to 7.
	const pastExtra = on ? 8 : 7;

	test(`${FLAG} ${state}: Continue after the extra 6.5 finished goes to ${pastExtra} beside a file holding 6 and 7`, async () => {
		test.setTimeout(120_000);
		const { app, page, profile } = await launch(on);
		try {
			seedJoinedFile(profile);
			await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: 'http://127.0.0.1:9/clip.mp4', mediaKind: 'mp4' },
				show: { match: show, episode: continueKitsuEpisode6 }
			});
			await routeShow(page, on, '6.5');
			await follow(page, `/anime/${SHOW_ID}`);
			await expect(
				page.getByRole('button', { name: `Continue · Episode ${pastExtra}` })
			).toBeVisible({ timeout: 30_000 });
		} finally {
			await stopApp(app);
		}
	});
}
