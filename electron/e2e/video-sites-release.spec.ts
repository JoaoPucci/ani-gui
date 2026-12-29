/**
 * A release's package asks no stand-in for the video sources' sites,
 * whatever its environment names.
 *
 * The e2e package's backend is a test-run build, which in a test run
 * asks megaplay, zokoanime and hianime at the loopback origins
 * `ANI_GUI_TEST_VIDEO_SITES` names (backend/src/sources/registry/
 * stand_in.rs); the switch-on play specs stand the sites in that way
 * (sources-play.ts). A release's backend is built without the feature,
 * so the code that reads the variable is not in it, which the
 * release-shaped jobs also check by searching the binary for the
 * variable's name. Here the release-shaped package is launched as the
 * e2e specs launch theirs, a test run with every site stood in and a
 * flags file the test-run key signed, and the Continue card's episode
 * is played: the switch stays off, so the play is the released one and
 * asks hianime's client, the client a stand-in would point. It asks the
 * real site, which the launch's refusing proxy turns away, and none of
 * the stand-ins is asked anything. So the play exercises hianime's
 * stand-in alone: megaplay's and zokoanime's pages are asked only with
 * the switch on, which a release cannot turn on with the test-run key,
 * and for them the search of the binary is the check.
 *
 * It runs on the release-shaped package `pnpm run dist` makes, in the
 * e2e workflow's release-shaped job, which names it with
 * ANI_GUI_E2E_RELEASE_PACKAGE, as flag-overrides-release.spec.ts does;
 * without that variable it is skipped, and says so.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { continueKitsuEpisode6, continueKitsuMatch } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, outboundAttempts, routerReady, stopApp } from './launch';
import { routeRealPlay } from './real-play';
import { SHOW } from './sources-play';
import { videoSites } from './video-sites';

const RELEASE = process.env.ANI_GUI_E2E_RELEASE_PACKAGE;

test.skip(!RELEASE, "runs on the release-shaped package, in the e2e workflow's release-shaped job");

test.beforeAll(() => {
	if (RELEASE && !existsSync(RELEASE)) {
		throw new Error(`prereq missing: ${RELEASE}\nrun: cd electron && pnpm run dist`);
	}
});

test('a play in a release asks none of the sites its environment stands in', async () => {
	test.setTimeout(120_000);
	const sites = await videoSites({
		megaplay: [{ mal: SHOW.mal, episode: 6, mode: 'sub', stream: 'video' }]
	});
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-release-sites-'));
	const flagsFile = writeFlagsFile(profile, { video_sources: true }, 'test-run key');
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
		{ binary: RELEASE, profile, flagsFile, videoSites: sites.named }
	);
	try {
		const page = await appWindow(app);
		await routerReady(app, page);
		await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
		expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({ video_sources: false });
		const play = await routeRealPlay(page, {
			profile,
			settings: { locale: 'en' },
			show: {
				match: { ...continueKitsuMatch, id: SHOW.kitsu },
				episode: continueKitsuEpisode6
			}
		});
		const isPlay = (r: { url(): string }) =>
			new URL(r.url()).pathname === '/api/play/stream' &&
			new URL(r.url()).searchParams.get('episode') === String(play.episode);
		// The play's stream of progress ends with its answer: finished,
		// the play is over.
		const over = Promise.race([
			page.waitForEvent('requestfinished', { predicate: isPlay, timeout: 60_000 }),
			page.waitForEvent('requestfailed', { predicate: isPlay, timeout: 60_000 })
		]);
		const card = page
			.getByRole('region', { name: /continue watching/i })
			.getByRole('button')
			.first();
		await expect(card).toContainText(String(play.episode), { timeout: 30_000 });
		await card.click();
		await over;
		expect(sites.asked, 'a stand-in was asked').toEqual([]);
		// The play went to the real site, turned away by the proxy.
		expect(outboundAttempts(app).some((host) => /hianime/.test(host))).toBe(true);
	} finally {
		await stopApp(app);
		sites.close();
	}
});
