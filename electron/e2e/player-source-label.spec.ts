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
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';

const FLAG = 'video_sources';
const clip = path.join(__dirname, 'fixtures', 'mp4', 'clip.mp4');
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
				stream: { upstreamUrl: `${media.origin}/clip.mp4`, mediaKind: 'mp4' }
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
