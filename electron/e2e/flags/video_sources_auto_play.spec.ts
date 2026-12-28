/**
 * Auto-play from one episode to the next, in each state of the video
 * sources' rollout switch, on the packaged app.
 *
 * Each spec plays the Continue card's episode (6, the history's last
 * plus one) through the app's own playback path (real-play.ts), lets
 * the real video element reach its end, and holds what the player does
 * there with no click:
 *
 * - with auto-play on and all twelve episodes playable, the next
 *   episode starts: the player asks the backend to play 7, the backend
 *   replays the row seeded for it, and the player opens on it and plays;
 * - at the last episode of a finished show, and at the last aired
 *   episode of an airing show whose source lists more, it stays where
 *   it is, asking for nothing;
 * - with auto-play off it stays, though Next would take a step;
 * - beside a file the profile keeps as holding 6 and 7, with the switch
 *   off, it goes on to 7: the released player knows no such file.
 *
 * A held episode, the switch on, stopping with its notice, is held in
 * flags/video_sources_steps.spec.ts.
 *
 * What the player does at the end is decided once the element's
 * `ended` event is handled: with the settings and the steps already in,
 * the page's handler either starts the switch to the next episode,
 * which marks the player busy with it at once, or returns. So each spec
 * listens for `ended` itself, after the page's own listener (listeners
 * run in the order they were added), waits one turn past it, for what
 * the handler set going to have run, and reads whether a switch is
 * under way. The specs that go on hold that this sign is there; the
 * ones that stay, that it is not, and that nothing was asked or moved.
 * No fixed wait is involved.
 *
 * The steps route is the backend's own (stubs.ts lets it through), and
 * everything else the pages ask is stubbed as in real-play.ts. No video
 * site is reached: every play is the backend's replay of a row the spec
 * seeds, naming a clip the spec serves itself. The fixture show's id is
 * not a Kitsu number, so with the switch on too the play is the
 * released path's replay, and the show's check is answered in the
 * released shape (real-play.ts) in both states: what the player asks
 * the steps route with is the count and extras, which both shapes carry
 * alike, as flags/video_sources_steps.spec.ts has it. The file holding
 * 6 and 7 is read by the steps route only for a show named by a Kitsu
 * number, whose play with the switch on is the sources', which would
 * ask their sites, which the offline backend cannot; auto-play across
 * such a file with the switch on is held by
 * frontend/tests/acceptance/joined-episodes.test.ts, as
 * flags/video_sources_joined.spec.ts says of Next.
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
import { continueKitsuEpisode6, continueKitsuMatch } from '../fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, routerReady, stopApp } from '../launch';
import {
	clipServer,
	playFromContinue,
	routeRealPlay,
	writeReplayConfig,
	type ContinueShow,
	type RealPlay
} from '../real-play';
import { answer } from '../stubs';
import { metadataDb, replayKey, replayRow, seedReplay } from '../../lib/e2e-replay.cjs';

const FLAG = 'video_sources';
const settings = { locale: 'en', use_custom_player_controls: true };

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Launch the app on a scratch profile with replays on, the switch in
 *  the state `on` names, and check the window was opened with it. */
async function launch(on: boolean): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-auto-play-'));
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
	await routerReady(app, page);
	await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ [FLAG]: on });
	return { app, page, profile };
}

/** The episode a play request names: the stream's query, or the body
 *  of a plain play. Null for any other request. */
function playedEpisode(url: URL, body: string | null): string | null {
	if (url.pathname === '/api/play/stream') return url.searchParams.get('episode');
	if (url.pathname === '/api/play') {
		return String((JSON.parse(body ?? '{}') as { episode?: unknown }).episode ?? '');
	}
	return null;
}

/** Records every play the player asks for past the card's own, the
 *  warms of the next episode apart, writes the row each reads, naming
 *  the same stream, so the backend replays it, and lets it through to
 *  the backend. Registered after routeRealPlay's, so it is asked
 *  first. */
async function routeLaterPlays(
	page: Page,
	play: RealPlay,
	{ profile, origin }: { profile: string; origin: string }
): Promise<{ plays: string[]; warms: string[] }> {
	const asked = { plays: [] as string[], warms: [] as string[] };
	const db = metadataDb(path.join(profile, 'cache'));
	await page.route('**/api/play**', async (r) => {
		const u = new URL(r.request().url());
		const episode = playedEpisode(u, r.request().postData());
		if (episode === null || episode === String(play.episode)) return r.fallback();
		const warm =
			u.searchParams.get('prefetch') === '1' ||
			(JSON.parse(r.request().postData() ?? '{}') as { prefetch?: unknown }).prefetch === true;
		(warm ? asked.warms : asked.plays).push(episode);
		const query =
			u.pathname === '/api/play/stream'
				? u.searchParams
				: (JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>);
		seedReplay(
			db,
			replayKey(query),
			replayRow({ upstreamUrl: `${origin}/clip.mp4`, mediaKind: 'mp4', episode: Number(episode) })
		);
		return r.fallback();
	});
	return asked;
}

/** The player's Next as it is drawn: naming `episode`, open or shut. */
async function nextDrawn(page: Page, episode: number, open: boolean) {
	const next = page
		.getByRole('group', { name: 'Episode navigation' })
		.getByRole('button', { name: 'Next episode' });
	await expect(next).toHaveText(new RegExp(`Ep ${episode}\\b`), { timeout: 30_000 });
	if (open) await expect(next).toBeEnabled({ timeout: 30_000 });
	else await expect(next).toBeDisabled({ timeout: 30_000 });
}

/** The player's auto-play switch. */
const autoPlaySwitch = (page: Page) =>
	page.getByRole('button', { name: 'Auto-play next episode', exact: true });

/** Plays the episode on screen to its end, and resolves once the
 *  page's own `ended` handler has run, and one turn past it, with
 *  whether a switch to another episode was then under way: the player
 *  busy with it (`.player-busy`), or the page already moved. */
async function playToEnd(page: Page): Promise<boolean> {
	return page.evaluate(async () => {
		const v = document.querySelector<HTMLVideoElement>('.player-video-slot video');
		if (!v) throw new Error('no video in the player slot');
		if (v.readyState < 1) {
			await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
		}
		const at = location.href;
		const handled = new Promise<boolean>((resolve) =>
			v.addEventListener(
				'ended',
				() =>
					setTimeout(
						() =>
							resolve(document.querySelector('.player-busy') !== null || location.href !== at),
						0
					),
				{ once: true }
			)
		);
		v.currentTime = Math.max(0, v.duration - 0.2);
		await v.play();
		return handled;
	});
}

/** What the page shows once the end is decided: its episode in the
 *  address, whether the video stands at its end, and the toasts. */
async function standing(page: Page) {
	return {
		episode: new URL(page.url()).searchParams.get('episode'),
		ended: await page.evaluate(
			() => document.querySelector<HTMLVideoElement>('.player-video-slot video')?.ended ?? null
		),
		toasts: await page.locator('.toast').count()
	};
}

/** The show the card plays with `match`'s fields over the fixture's. */
function showWith(match: Record<string, unknown>): ContinueShow {
	return { match: { ...continueKitsuMatch, ...match }, episode: continueKitsuEpisode6 };
}

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';

	test(`${FLAG} ${state}: with auto-play on, the next episode starts at the end with no click`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings: { ...settings, auto_play_next: true },
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			const asked = await routeLaterPlays(page, play, { profile, origin: host.origin });
			await playFromContinue(page, play);
			await expect(autoPlaySwitch(page)).toHaveAttribute('aria-pressed', 'true');
			await nextDrawn(page, 7, true);
			// The end set the switch going by itself.
			expect(await playToEnd(page)).toBe(true);
			// The player went on to 7: the backend replayed the row seeded for
			// it, and the player opened on the session and plays it.
			await page.waitForURL(/[?&]episode=7(&|$)/, { timeout: 30_000 });
			expect([...asked.plays, ...asked.warms]).toContain('7');
			expect(new URL(page.url()).searchParams.get('cache_hit')).toBe('1');
			await expect
				.poll(() => play.marked, { message: 'the watch of 7 recorded once its player opened' })
				.toEqual(['6', '7']);
			await expect
				.poll(
					() =>
						page.evaluate(() => {
							const v = document.querySelector<HTMLVideoElement>('.player-video-slot video');
							return v !== null && !v.paused && v.currentTime > 0;
						}),
					{ timeout: 30_000, message: 'episode 7 playing' }
				)
				.toBe(true);
			const nav = page.getByRole('group', { name: 'Episode navigation' });
			await expect(nav.getByRole('button', { name: 'Previous episode' })).toHaveText(/Ep 6\b/, {
				timeout: 30_000
			});
			await nextDrawn(page, 8, true);
			await expect(page.locator('.toast')).toHaveCount(0);
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: at the end of the last episode of a finished show, auto-play stays`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			// The card's episode, 6, is the show's last.
			const play = await routeRealPlay(page, {
				profile,
				settings: { ...settings, auto_play_next: true },
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' },
				show: showWith({ episode_count: 6 })
			});
			const asked = await routeLaterPlays(page, play, { profile, origin: host.origin });
			await playFromContinue(page, play);
			await expect(autoPlaySwitch(page)).toHaveAttribute('aria-pressed', 'true');
			await nextDrawn(page, 7, false);
			expect(await playToEnd(page)).toBe(false);
			expect(asked.plays).toEqual([]);
			expect(await standing(page)).toEqual({ episode: '6', ended: true, toasts: 0 });
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: at the end of the last aired episode of an airing show, auto-play stays though the source lists more`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			// Twelve listed and playable; six aired, the card's the last.
			const play = await routeRealPlay(page, {
				profile,
				settings: { ...settings, auto_play_next: true },
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' },
				show: showWith({ status: 'current' })
			});
			await page.route('**/api/kitsu/airing/**', (r) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify({
						aired: 6,
						next_episode: 7,
						next_airing_at: 4_102_444_800,
						upcoming: []
					})
				})
			);
			const asked = await routeLaterPlays(page, play, { profile, origin: host.origin });
			await playFromContinue(page, play);
			await expect(autoPlaySwitch(page)).toHaveAttribute('aria-pressed', 'true');
			await nextDrawn(page, 7, false);
			expect(await playToEnd(page)).toBe(false);
			expect(asked.plays).toEqual([]);
			expect(await standing(page)).toEqual({ episode: '6', ended: true, toasts: 0 });
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: with auto-play off, the episode stays at its end though Next is open`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings: { ...settings, auto_play_next: false },
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			const asked = await routeLaterPlays(page, play, { profile, origin: host.origin });
			await playFromContinue(page, play);
			await expect(autoPlaySwitch(page)).toHaveAttribute('aria-pressed', 'false');
			await nextDrawn(page, 7, true);
			expect(await playToEnd(page)).toBe(false);
			expect(asked.plays).toEqual([]);
			expect(await standing(page)).toEqual({ episode: '6', ended: true, toasts: 0 });
		} finally {
			host.close();
			await stopApp(app);
		}
	});
}

/** The Kitsu number the kept file's show is named by: the steps route
 *  reads kept files only for a show named so. */
const JOINED_SHOW = '9001';

test(`${FLAG} off: beside a file the profile keeps as holding 6 and 7, auto-play goes on to 7`, async () => {
	test.setTimeout(120_000);
	const host = await clipServer();
	const { app, page, profile } = await launch(false);
	try {
		// Show 9001's file for 6 kept as holding 6 and 7 by every source,
		// as a switched-on play that found it would leave it
		// (flags/video_sources_joined.spec.ts).
		const db = metadataDb(path.join(profile, 'cache'));
		for (const source of ['megaplay', 'zokoanime', 'hianime']) {
			seedReplay(db, `source-joined:v1:${source}:sub::${JOINED_SHOW}`, [
				{ first: 6, last: 7, secs: 2868, split: 1440 }
			]);
		}
		const play = await routeRealPlay(page, {
			profile,
			settings: { ...settings, auto_play_next: true },
			stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' },
			show: showWith({ id: JOINED_SHOW })
		});
		const asked = await routeLaterPlays(page, play, { profile, origin: host.origin });
		await playFromContinue(page, play);
		await nextDrawn(page, 7, true);
		expect(await playToEnd(page)).toBe(true);
		await page.waitForURL(/[?&]episode=7(&|$)/, { timeout: 30_000 });
		expect([...asked.plays, ...asked.warms]).toContain('7');
		await expect.poll(() => play.marked).toEqual(['6', '7']);
	} finally {
		host.close();
		await stopApp(app);
	}
});
