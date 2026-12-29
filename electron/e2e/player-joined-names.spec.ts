/**
 * The player plays a file that holds two episodes as one, in the
 * packaged app's own Chromium: its top bar, its episode buttons and the
 * window's title name both episodes ("Episodes 6–7", "Ep 6–7") wherever
 * playback is, before where the second begins in the file, past it, and
 * after a seek back. Both episodes' cards are the one playing, and a
 * press on either does nothing: no play is asked and the stream stays
 * where it is. Next, before the split, leaves the file for a play of
 * the episode it names rather than moving to where 7 begins in the
 * stream. Handed to the external player past the split, the file is
 * still named as one, and so is it in the notice that the player did
 * not start.
 *
 * A play says how far its file goes (`covers=` in the player's address,
 * $lib/play/play-url) only with the video sources switched on, and such
 * a play asks the sources' sites, which this spec does not stand in
 * (sources-play.ts does): a play in the sources never replays a kept
 * row. So the stream is played
 * as every player spec plays one, from the Continue card with the switch
 * off (real-play.ts), and the player is then opened on the same session
 * at the address a play with the switch on writes for a file holding
 * episodes 6 and 7, with 7 beginning 40 s in. Without that, the address
 * says nothing of what the file holds, and the player names 6 wherever
 * playback is. Which pages write `covers=` in each state, and the naming
 * in each, are held by frontend/tests/acceptance/joined-episodes.test.ts.
 *
 * The stream is `fixtures/mp4/clip.mp4`: 150 s of ffmpeg's testsrc (see
 * player-handoff-unload.spec.ts for how it was made).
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
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { continueKitsuEpisode6 } from './fixtures/kitsu';
import { answer } from './stubs';
import { CONTINUE_EPISODE, playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';

const clip = path.join(__dirname, 'fixtures', 'mp4', 'clip.mp4');
const settings = { locale: 'en', use_custom_player_controls: true };
const LATER = CONTINUE_EPISODE + 1;
const SPLIT = 40;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

async function launch(): Promise<{
	app: ElectronApplication;
	page: Page;
	profile: string;
}> {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-joined-names-'));
	writeReplayConfig(tmp);
	const app = await launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			HOME: tmp,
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

/** A host for the clip that answers byte ranges at once, so the player
 *  can seek in it. A HEAD, the backend's check that the stream answers
 *  before it replays the play, sends nothing. */
async function clipServer(): Promise<{ origin: string; close: () => void }> {
	const body = fs.readFileSync(clip);
	const head = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' };
	const server = http.createServer((req, res) => {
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

const playhead = (page: Page) =>
	page.evaluate(
		() =>
			(document.querySelector('.player-video-slot video') as HTMLVideoElement | null)
				?.currentTime ?? 0
	);

/** Seeks the player's video to `seconds` and waits until it is there. */
async function seek(page: Page, seconds: number) {
	await page.evaluate((s) => {
		(document.querySelector('.player-video-slot video') as HTMLVideoElement).currentTime = s;
	}, seconds);
	await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(seconds);
}

/** What the player names as playing: its top bar, its episode buttons'
 *  current one, the window's title, and the strip's cards marked
 *  playing. */
const named = (page: Page) =>
	page.evaluate(() => ({
		bar: document.querySelector('.np-ep')?.textContent?.trim() ?? null,
		nav: document.querySelector('.ep-current-btn span')?.textContent?.trim() ?? null,
		title: document.title,
		cards: Array.from(document.querySelectorAll('.ep-card-current')).map(
			(c) => c.closest('li')?.getAttribute('data-ep-num') ?? null
		)
	}));

/** The player names episode `n` alone. */
async function namesEpisode(page: Page, n: number) {
	await expect
		.poll(() => named(page), { timeout: 15_000 })
		.toMatchObject({ bar: `Episode ${n}`, nav: `Ep ${n}` });
	expect((await named(page)).title).toMatch(new RegExp(`^Ep ${n} · `));
}

/** The player names the file of 6 and 7 as one, both cards playing. */
async function namesFile(page: Page) {
	const range = `${CONTINUE_EPISODE}–${LATER}`;
	await expect
		.poll(() => named(page), { timeout: 15_000 })
		.toMatchObject({
			bar: `Episodes ${range}`,
			nav: `Ep ${range}`,
			cards: [String(CONTINUE_EPISODE), String(LATER)]
		});
	expect((await named(page)).title).toMatch(new RegExp(`^Ep ${range} · `));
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

/** The show's episode list holds 7 beside 6, so the strip has a card
 *  for each episode the file holds. */
async function routeSeven(page: Page) {
	const seven = {
		...continueKitsuEpisode6,
		id: 'ep-7',
		number: LATER,
		relative_number: LATER,
		canonical_title: 'Episode Seven'
	};
	await page.route('**/api/kitsu/episodes/**', (r) =>
		answer(r, {
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify([continueKitsuEpisode6, seven])
		})
	);
}

/** Opens the player on the same session at the address a play with the
 *  switch on writes for the file of 6 and 7. */
async function openJoined(page: Page) {
	const url = new URL(page.url());
	url.searchParams.set('covers', String(LATER));
	url.searchParams.set('split', String(SPLIT));
	await follow(page, `${url.pathname}${url.search}`);
	await page.waitForURL(/split=/, { timeout: 15_000 });
}

const card = (page: Page, n: number) => page.locator(`li[data-ep-num="${n}"] button.ep-card`);

/** Answers every play of an episode other than the file's own itself,
 *  so none reaches the offline backend, and keeps the episodes of the
 *  ones the viewer asked for (a warm of the next episode says
 *  `prefetch=1`).
 *
 *  Which episode Next names is the backend's steps route's answer
 *  (flags/video_sources_steps.spec.ts). With the switch on it reads the
 *  file the play said goes to 7 and names 8; the backend here runs with
 *  the switch off and names 7, and no spec stubs that route
 *  (stubs.ts). So this spec holds that Next leaves the file for a play,
 *  and frontend/tests/acceptance/joined-episodes.test.ts that it names
 *  the episode past the file, as flags/video_sources_joined.spec.ts
 *  says of the player's Next. */
async function routeOtherPlays(page: Page): Promise<() => number[]> {
	const asked: number[] = [];
	await page.route(
		(u) =>
			u.pathname === '/api/play/stream' &&
			u.searchParams.get('episode') !== String(CONTINUE_EPISODE),
		(r) => {
			const q = new URL(r.request().url()).searchParams;
			if (q.get('prefetch') !== '1') asked.push(Number(q.get('episode')));
			return r.abort();
		}
	);
	return () => asked;
}

for (const joined of [false, true]) {
	const what = joined
		? `a file that says it holds ${CONTINUE_EPISODE} and ${LATER} is named as one wherever playback is, and Next leaves it`
		: `a file that says nothing of what it holds is named ${CONTINUE_EPISODE} throughout`;

	test(`the player: ${what}`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch();
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			const otherPlays = await routeOtherPlays(page);
			if (joined) await routeSeven(page);
			await playFromContinue(page, play);
			if (joined) await openJoined(page);
			const names = () => (joined ? namesFile(page) : namesEpisode(page, CONTINUE_EPISODE));
			await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThan(1);
			await names();
			await seek(page, SPLIT + 20);
			await names();
			await seek(page, 0);
			await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeLessThan(SPLIT);
			await names();
			if (!joined) return;

			// A press on either card the file holds does nothing: no play is
			// asked, and the stream stays where it is, at the same address.
			const address = page.url();
			await seek(page, SPLIT + 20);
			for (const n of [LATER, CONTINUE_EPISODE]) {
				await card(page, n).click();
				await page.waitForTimeout(500);
				expect(await playhead(page)).toBeGreaterThanOrEqual(SPLIT);
			}
			expect(page.url()).toBe(address);
			expect(otherPlays()).toEqual([]);
			await names();

			// Before the split, Next asks for a play of another episode, and
			// the stream does not move to where 7 begins.
			await seek(page, 0);
			await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeLessThan(SPLIT);
			const next = page.locator('button[aria-label="Next episode"]');
			await expect(next).toBeEnabled({ timeout: 15_000 });
			const before = otherPlays().length;
			await next.click();
			await expect.poll(() => otherPlays().length, { timeout: 15_000 }).toBeGreaterThan(before);
			expect(await playhead(page)).toBeLessThan(SPLIT);
		} finally {
			await stopApp(app);
			host.close();
		}
	});
}

test(`the player: handed to the external player past the split, a file holding ${CONTINUE_EPISODE} and ${LATER} is still named as one, and so is it in the notice`, async () => {
	test.setTimeout(120_000);
	const host = await clipServer();
	const { app, page, profile } = await launch();
	try {
		const play = await routeRealPlay(page, {
			profile,
			settings,
			stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
		});
		await routeOtherPlays(page);
		await routeSeven(page);
		await playFromContinue(page, play);
		await openJoined(page);
		await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThan(1);
		await seek(page, SPLIT + 20);
		await namesFile(page);

		// Hand it to the external player: the mp4 is let go of. The stub
		// answers that the player did not start, which the app says,
		// naming the file's episodes.
		await page.locator('button[aria-label="More actions"]').click();
		await page.getByRole('menuitem', { name: /Open in mpv/ }).click();
		const src = () =>
			page.evaluate(
				() =>
					(
						document.querySelector('.player-video-slot video') as HTMLVideoElement | null
					)?.getAttribute('src') ?? null
			);
		await expect.poll(src).toBeNull();
		const dialog = page.getByRole('alertdialog');
		await dialog.waitFor({ timeout: 15_000 });
		await expect(dialog).toContainText(
			`Couldn't open episodes ${CONTINUE_EPISODE}–${LATER} externally`
		);
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		await namesFile(page);
	} finally {
		await stopApp(app);
		host.close();
	}
});
