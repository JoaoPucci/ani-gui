/**
 * Watch together waits out an episode switch, in the packaged app's own
 * Chromium: greyed, drawing no hover and taking no press while the
 * switch is on its way, and handing the new episode once it has landed.
 *
 * An episode switch replaces the episode on screen only once its
 * navigation lands, and Watch together hands Syncplay the episode on
 * screen, so a press meanwhile would hand the one the viewer is
 * leaving. The acceptance tier holds the rule for every entry that
 * hands the episode elsewhere ($lib/play/handoff-open); this checks
 * what the viewer meets in the real app: the item in the player's own
 * menu and in the ⋯ menu disabled, drawn at half opacity and with no
 * hover background for the whole switch, and enabled again once the
 * next episode is playing.
 *
 * The episode is `fixtures/mp4/clip.mp4`, played from the Continue
 * card through the backend's play route (real-play.ts). The switch is
 * to the next episode, whose play the spec holds until it lets it go,
 * then answers from a row it seeds as real-play.ts does for the card's.
 * Syncplay's route is answered by real-play.ts's stub, with the
 * backend's answer for a Syncplay that will not start, so nothing is
 * launched and the app's failure dialog names the episode it was
 * handed. The window is not fullscreen, so the loading overlay holds
 * the pointer while a switch is on its way: each menu's button is then
 * focused and its menu opened with Enter.
 */
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { CONTINUE_EPISODE, playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';
import { metadataDb, replayKey, replayRow, seedReplay } from '../lib/e2e-replay.cjs';

const clip = path.join(__dirname, 'fixtures', 'mp4', 'clip.mp4');
const NEXT = CONTINUE_EPISODE + 1;

const settings = { locale: 'en', use_custom_player_controls: true };

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

async function launch(): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-handoff-switch-'));
	writeReplayConfig(tmp);
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: tmp }
	);
	const page = await appWindow(app);
	return { app, page, profile: tmp };
}

/** A host for the clip, answering byte ranges at once. A HEAD — the
 *  backend's check that the stream answers before it replays a play —
 *  sends no body. */
async function clipServer(): Promise<{ origin: string; close: () => void }> {
	const body = fs.readFileSync(clip);
	const server = http.createServer((req, res) => {
		const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' };
		if (req.method === 'HEAD') {
			res.writeHead(200, { ...head, 'content-length': body.length }).end();
			return;
		}
		const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? '');
		if (!range) {
			res.writeHead(200, { ...head, 'content-length': body.length }).end(body);
			return;
		}
		const start = Number(range[1]);
		const end = range[2] ? Number(range[2]) : body.length - 1;
		res
			.writeHead(206, {
				...head,
				'content-length': end - start + 1,
				'content-range': `bytes ${start}-${end}/${body.length}`
			})
			.end(body.subarray(start, end + 1));
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

const playingEpisode = (page: Page) => new URL(page.url()).searchParams.get('episode');
const videoTime = (page: Page) =>
	page.evaluate(
		() =>
			(document.querySelector('.player-video-slot video') as HTMLVideoElement | null)
				?.currentTime ?? 0
	);

/** The background `item` draws with `:hover` held on it through
 *  DevTools, as a pointer resting on it would hold it, once any
 *  transition has run out; during a switch the loading overlay keeps a
 *  real pointer off it. Afterwards each of the hover, the marker the
 *  lookup uses and the session is let go of, whether the read threw or
 *  not; a step of that which fails does not stop the others, nor take
 *  the place of the read's own error. */
async function backgroundOnHover(page: Page, item: Locator): Promise<string> {
	const cdp = await page.context().newCDPSession(page);
	let nodeId: number | null = null;
	try {
		await cdp.send('DOM.enable');
		await cdp.send('CSS.enable');
		await item.evaluate((el) => el.setAttribute('data-e2e-hover', ''));
		const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
		({ nodeId } = await cdp.send('DOM.querySelector', {
			nodeId: root.nodeId,
			selector: '[data-e2e-hover]'
		}));
		await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['hover'] });
		return await settledBackground(item);
	} finally {
		// A lookup that matches nothing answers node 0.
		if (nodeId) {
			await cdp
				.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
				.catch(() => {});
		}
		await item
			.evaluate((el) => el.removeAttribute('data-e2e-hover'), undefined, { timeout: 2_000 })
			.catch(() => {});
		await cdp.detach().catch(() => {});
	}
}

/** The item's background once any transition on it has run out: read
 *  at once, a background on its way in still reads as where it starts. */
const settledBackground = (item: Locator) =>
	item.evaluate(async (el) => {
		// Reading the style starts any transition a change has queued.
		void getComputedStyle(el).backgroundColor;
		await Promise.all(el.getAnimations().map((a) => a.finished));
		return getComputedStyle(el).backgroundColor;
	});

/** The menu behind `opener`, which is focused and opened with Enter. */
async function openByKeyboard(page: Page, opener: Locator, menu: Locator) {
	await opener.focus();
	await page.keyboard.press('Enter');
	await expect(menu).toBeVisible();
}

test('Watch together is greyed out while the player switches episodes, and hands the new episode once it has landed', async () => {
	test.setTimeout(120_000);
	const host = await clipServer();
	const { app, page, profile } = await launch();
	try {
		const stream = { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' as const };
		const play = await routeRealPlay(page, { profile, settings, stream });
		// The next episode's play — the warm the player sends for it, and
		// the switch — waits for the spec, then is answered from a seeded
		// row. Routed after real-play.ts's handler, so asked first.
		let release: () => void = () => {};
		const released = new Promise<void>((r) => (release = r));
		const db = metadataDb(path.join(profile, 'cache'));
		await page.route(
			(url) => url.pathname === '/api/play/stream',
			async (r) => {
				const asked = new URL(r.request().url()).searchParams;
				if (asked.get('episode') !== String(NEXT)) return r.fallback();
				await released;
				seedReplay(db, replayKey(asked), replayRow({ ...stream, episode: NEXT }));
				return r.continue();
			}
		);
		await playFromContinue(page, play);
		await expect.poll(() => videoTime(page), { timeout: 30_000 }).toBeGreaterThan(1);

		const frame = page.locator('section.player-frame');
		const playerMenuButton = page.locator('button[aria-label="More"]');
		const playerMenu = page.locator('#pc-overflow-menu');
		const moreButton = page.locator('button[aria-label="More actions"]');
		const moreMenu = page.locator('#np-more-menu');
		const watchTogether = (menu: Locator) =>
			menu.getByRole('menuitem', { name: 'Watch together' });

		// The switch to the next episode, on its way until the spec lets
		// its play go.
		await page.locator('button[aria-label="Next episode"]').click();
		await expect(frame).toHaveClass(/player-busy/);

		for (const [opener, menu] of [
			[playerMenuButton, playerMenu],
			[moreButton, moreMenu]
		] as const) {
			await openByKeyboard(page, opener, menu);
			const item = watchTogether(menu);
			await expect(item).toBeDisabled();
			await expect(item).toHaveCSS('opacity', '0.5');
			await expect(item).toHaveCSS('cursor', 'not-allowed');
			// A pointer on it draws no hover: it is not something to press.
			expect(await backgroundOnHover(page, item)).toBe('rgba(0, 0, 0, 0)');
			await page.keyboard.press('Escape');
			await expect(menu).toBeHidden();
		}
		expect(playingEpisode(page), 'still on the episode the switch leaves').toBe(
			String(CONTINUE_EPISODE)
		);

		// The switch lands, and the next episode plays.
		release();
		await expect(frame).not.toHaveClass(/player-busy/, { timeout: 30_000 });
		expect(playingEpisode(page)).toBe(String(NEXT));

		// Watch together takes a press again, and hands the new episode:
		// the stub answers that Syncplay did not start, for that episode.
		await page.locator('.player-frame').hover();
		await playerMenuButton.click();
		const item = watchTogether(playerMenu);
		await expect(item).toBeEnabled();
		await expect(item).toHaveCSS('opacity', '1');
		await expect(item).toHaveCSS('cursor', 'pointer');
		// The hover held above is one the menu draws on an item it takes
		// a press on.
		expect(await backgroundOnHover(page, item)).toBe('rgba(255, 255, 255, 0.1)');
		await item.click();
		const dialog = page.getByRole('alertdialog');
		await expect(dialog).toContainText(`Couldn't start Syncplay for episode ${NEXT}`, {
			timeout: 15_000
		});
	} finally {
		await stopApp(app);
		host.close();
	}
});
