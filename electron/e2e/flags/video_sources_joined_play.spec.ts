/**
 * A video holding two episodes, played with the video sources switched
 * on, on the packaged app: auto-play goes past the file, and finishing
 * it tells the trackers the last episode it holds.
 *
 * megaplay keeps its file for episode 6 as holding 6 and 7, as a play
 * that found it would (backend/src/sources/joins.rs), seeded here as
 * flags/video_sources_joined.spec.ts seeds it; its stand-in serves that
 * file for 6, and episode 8. The Continue card plays 6 through the
 * sources' plan (sources-play.ts), and the session says the file
 * covers 7. With auto-play on, the end of the file goes on to 8: 7 is
 * not asked for. The end is told to the backend, its own route
 * answering (`/api/play/finished`), and the player then tells AniList
 * the show's progress is 7, the file's last episode, not the 6 it
 * started on. AniList is signed in as the main process's keyring
 * answers (topbar-crowded.spec.ts does the same), and the write is the
 * renderer's request to the backend (`/api/account/update/anilist`),
 * answered here: the backend would send it on to AniList, which a test
 * launch cannot reach. This is the packaged-app half of what
 * frontend/tests/acceptance/joined-episodes.test.ts holds against a
 * stubbed backend.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { packagedBinary, stopApp } from '../launch';
import { playToEnd } from '../player-end';
import {
	SHOW,
	episodePagesAsked,
	launchOnSources,
	pictureUp,
	playFromContinueOnSources,
	routeSourcesPlay
} from '../sources-play';
import { answer } from '../stubs';
import { videoSites } from '../video-sites';
import { metadataDb, seedReplay } from '../../lib/e2e-replay.cjs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Signed in to AniList, as the keyring answers the main process. */
async function signedInToAniList(app: ElectronApplication) {
	await app.evaluate(({ ipcMain }) => {
		ipcMain.removeHandler('ani-gui:account:get-token');
		ipcMain.handle('ani-gui:account:get-token', (_e, provider: string) =>
			provider === 'anilist'
				? {
						ok: true,
						payload: {
							access_token: 'stub',
							refresh_token: null,
							expires_at_epoch_s: 4_102_444_800,
							user_id: '1',
							username: 'tester',
							avatar_url: null
						}
					}
				: { ok: false, kind: 'not_found' }
		);
	});
}

/** Over sources-play.ts's routes: the end of a file let through to the
 *  backend, and every tracker write recorded and answered as one the
 *  tracker took. */
async function routeTheEnd(page: Page) {
	const seen = {
		finished: [] as Record<string, unknown>[],
		writes: [] as { provider: string; body: Record<string, unknown>; afterTheEnd: boolean }[]
	};
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p === '/api/play/finished') {
			seen.finished.push(JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>);
			return r.continue();
		}
		const update = /^\/api\/account\/update\/([a-z]+)$/.exec(p);
		if (update) {
			seen.writes.push({
				provider: update[1],
				body: JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>,
				afterTheEnd: seen.finished.length > 0
			});
			return answer(r, { status: 200, contentType: 'application/json', body: 'null' });
		}
		return r.fallback();
	});
	return seen;
}

/** Every play the page asks the backend for, by episode. */
function playsAsked(page: Page): string[] {
	const asked: string[] = [];
	page.on('request', (r) => {
		const u = new URL(r.url());
		if (u.pathname === '/api/play/stream') asked.push(u.searchParams.get('episode') ?? '');
	});
	return asked;
}

test('auto-play across a video holding episodes 6 and 7 goes on to 8, and finishing it tells AniList 7', async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({
		megaplay: [
			{ mal: SHOW.mal, episode: 6, mode: 'sub', stream: 'video' },
			{ mal: SHOW.mal, episode: 8, mode: 'sub', stream: 'video' }
		]
	});
	const { app, page, profile } = await launchOnSources(sites, { before: signedInToAniList });
	try {
		// The file for 6 holds 6 and 7: 24 s long, 7 from 12 s in.
		seedReplay(metadataDb(path.join(profile, 'cache')), `source-joined:v1:megaplay:sub::${SHOW.kitsu}`, [
			{ first: 6, last: 7, secs: 24, split: 12 }
		]);
		const asked = playsAsked(page);
		const play = await routeSourcesPlay(page, profile, { settings: { auto_play_next: true } });
		const seen = await routeTheEnd(page);
		await playFromContinueOnSources(page, play);
		await pictureUp(page);
		await expect(
			page.getByRole('button', { name: 'Auto-play next episode', exact: true })
		).toHaveAttribute('aria-pressed', 'true');
		const next = page
			.getByRole('group', { name: 'Episode navigation' })
			.getByRole('button', { name: 'Next episode' });
		// Next steps past the file.
		await expect(next).toHaveText(/Ep 8\b/, { timeout: 30_000 });
		await expect(next).toBeEnabled({ timeout: 30_000 });
		expect(await playToEnd(page)).toBe(true);
		await page.waitForURL(/[?&]episode=8(&|$)/, { timeout: 30_000 });
		await pictureUp(page);
		expect(asked).not.toContain('7');
		expect(episodePagesAsked(sites, 'megaplay')).toContain(`${SHOW.mal}/8/sub`);
		expect(episodePagesAsked(sites, 'megaplay')).not.toContain(`${SHOW.mal}/7/sub`);
		// The end of the file was told, naming the episode it was asked by
		// and the last one it covers, and after it AniList was told 7: the
		// file's last episode, never the 6 it started on. Each play's start
		// tells its own episode too (6, then 8), and the backend keeps the
		// count from moving back (commands/account.rs), so the 7 landing
		// after the 8 lowers nothing.
		await expect.poll(() => seen.finished.length, { timeout: 30_000 }).toBeGreaterThan(0);
		expect(seen.finished[0]).toMatchObject({ episode: '6', kitsu_id: SHOW.kitsu, covers: 7 });
		const toldAfterTheEnd = () =>
			seen.writes.filter((w) => w.afterTheEnd && w.provider === 'anilist').map((w) => w.body.progress);
		await expect
			.poll(toldAfterTheEnd, { timeout: 30_000, message: 'AniList told the file is watched' })
			.toContain(7);
		expect(toldAfterTheEnd()).not.toContain(6);
		expect(seen.writes.every((w) => w.provider === 'anilist' && w.body.kitsu_id === SHOW.kitsu)).toBe(
			true
		);
	} finally {
		await stopApp(app);
		sites.close();
	}
});
