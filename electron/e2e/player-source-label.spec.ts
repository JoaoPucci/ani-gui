/**
 * The player's source label, in the e2e package, in each state of the
 * video sources' rollout switch.
 *
 * The e2e package's backend keeps the Debug page's flag overrides (its
 * `flag-overrides` feature), and with them the route the label reads
 * (`GET /api/play/source`, backend/src/api/play_source.rs). The play is
 * the Continue card's, replayed from the row the spec seeds
 * (real-play.ts), and that row names where its stream came from as a
 * play of hianime's HD-1 server whose embed was zokoanime's page
 * (fixtures/replay-row.json). The label names it in the player's
 * controls, beside the time, and fades out with them when the pointer
 * leaves the player.
 *
 * The card's show has no Kitsu id the video sources take, so its play
 * is the replay in both states of the switch: what differs is the
 * launch, not the play. A play the video sources serve cannot be made
 * here, since the backend reaches no host; the backend's own tests hold
 * what such a play's session names (commands/play_sources_test.rs).
 * A release's package has no route, and no label:
 * flag-overrides-release.spec.ts holds that on the release-shaped one.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { clipServer, playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';

const FLAG = 'video_sources';
const settings = { locale: 'en', use_custom_player_controls: true };

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Launch the app on a scratch profile with replays on and the switch
 *  in the state `on` names, and check the window was opened with it. */
async function launch(on: boolean): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-source-label-'));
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

/** The opacity the label is drawn at: its own times every ancestor's,
 *  up to the player's frame. */
function drawnOpacity(page: Page): Promise<number> {
	return page.getByTestId('player-source').evaluate((el) => {
		let opacity = 1;
		for (let at: Element | null = el; at; at = at.parentElement) {
			opacity *= Number(getComputedStyle(at).opacity);
			if (at.classList.contains('player-frame')) break;
		}
		return opacity;
	});
}

for (const on of [false, true]) {
	test(`the player names where its stream came from, and the label hides with the controls (switch ${on ? 'on' : 'off'})`, async () => {
		test.setTimeout(120_000);
		const media = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${media.origin}/clip.mp4`, mediaKind: 'mp4' },
				source: true
			});
			await playFromContinue(page, play);
			const session = new URL(page.url()).searchParams.get('session');
			expect(session, 'the player is on a session').toBeTruthy();

			const frame = page.locator('section.player-frame');
			await frame.hover();
			const label = page.getByTestId('player-source');
			await expect(label).toHaveText('source: hianime HD-1 · via zokoanime.video · sub', {
				timeout: 30_000
			});
			// In the controls' row, beside the time.
			await expect(page.locator('.pc-buttons-row [data-testid="player-source"]')).toHaveCount(1);
			await expect.poll(() => drawnOpacity(page)).toBe(1);

			// The pointer leaves the player: the controls fade, and the
			// label with them.
			await page.mouse.move(1, 1);
			await expect.poll(() => drawnOpacity(page), { timeout: 10_000 }).toBe(0);
		} finally {
			await stopApp(app);
			media.close();
		}
	});
}

/** The smallest window the app opens (lib/app-window.cjs), held as the
 *  page's viewport: the session's window manager may size the window
 *  itself after launch. */
const SMALLEST = { width: 960, height: 600 };

/** A server row and host far longer than a row of controls has room
 *  for, so the label must give way. */
const LONG = {
	site: 'site',
	server: 'a-server-row-with-a-name-far-longer-than-any-listing-gives-one',
	host: 'a-player-page-host-whose-name-runs-on-past-the-width-of-the-row.example'
};

test('in the smallest window a long label gives way before the controls do', async () => {
	test.setTimeout(120_000);
	const media = await clipServer();
	const { app, page, profile } = await launch(false);
	try {
		const play = await routeRealPlay(page, {
			profile,
			settings,
			stream: { upstreamUrl: `${media.origin}/clip.mp4`, mediaKind: 'mp4', origin: LONG },
			source: true
		});
		await playFromContinue(page, play);
		await page.setViewportSize(SMALLEST);
		await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(SMALLEST.width);
		await page.locator('section.player-frame').hover();
		const label = page.getByTestId('player-source');
		await expect(label).toHaveText(/^source: /, { timeout: 30_000 });
		// Cut short: the label's text runs past the room it was given.
		const cut = await label.evaluate((el) => ({ text: el.scrollWidth, room: el.clientWidth }));
		expect(cut.text > cut.room, `the label is cut short: ${JSON.stringify(cut)}`).toBe(true);
		const row = await page.locator('.pc-buttons-row').evaluate((r) => ({
			buttons: [...r.querySelectorAll<HTMLElement>('.pc-btn')].map((b) => ({
				name: b.getAttribute('aria-label'),
				width: b.getBoundingClientRect().width
			})),
			fits: r.scrollWidth <= r.clientWidth
		}));
		// The row overflows nothing, and every button keeps its 48px to
		// within a fraction of one: the buttons may shrink too, but the
		// label gives way a thousand times as fast.
		expect(row.fits).toBe(true);
		for (const b of row.buttons) expect(b.width, String(b.name)).toBeGreaterThan(47.5);
	} finally {
		await stopApp(app);
		media.close();
	}
});
