/**
 * The player names the episode playback is in, across a file that holds
 * two episodes, in the packaged app's own Chromium: its top bar, its
 * episode buttons and the window's title say the first episode before
 * where the second begins in the file, the second past it, and the
 * first again after a seek back. A press on the card of the other
 * episode the file holds seeks to where that one begins, in the same
 * stream, and one on the card playing does nothing; before the split,
 * Next names the second episode and goes on to where it begins; past
 * it, Previous names the first episode and goes back to the file's
 * start.
 * Handed to the external player past the split, a press on the first
 * episode's card brings the stream back at the file's start, with no
 * new play.
 *
 * A play says where the later episode begins (`split=` in the player's
 * address, $lib/play/play-url) only with the video sources switched on,
 * and such a play asks the sources' sites, which the offline backend
 * cannot: a play in the sources never replays a kept row. So the stream
 * is played as every player spec plays one, from the Continue card with
 * the switch off (real-play.ts), and the player is then opened on the
 * same session at the address a play with the switch on writes for a
 * file holding episodes 6 and 7, with 7 beginning 40 s in. Without that,
 * the address says nothing of what the file holds, and the player names
 * 6 wherever playback is. Which pages write `split=` in each state, and
 * the naming in each, are held by
 * frontend/tests/acceptance/joined-episodes.test.ts.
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

async function launch(): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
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
 *  current one, and the window's title. */
const named = (page: Page) =>
	page.evaluate(() => ({
		bar: document.querySelector('.np-ep')?.textContent?.trim() ?? null,
		nav: document.querySelector('.ep-current-btn span')?.textContent?.trim() ?? null,
		title: document.title
	}));

async function namesEpisode(page: Page, episode: number) {
	await expect
		.poll(() => named(page), { timeout: 15_000 })
		.toMatchObject({ bar: `Episode ${episode}`, nav: `Ep ${episode}` });
	expect((await named(page)).title).toMatch(new RegExp(`^Ep ${episode} · `));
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

for (const joined of [false, true]) {
	const what = joined
		? `a file that says it holds ${CONTINUE_EPISODE} and ${LATER} names the episode playback is in`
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
			if (joined) await routeSeven(page);
			await playFromContinue(page, play);
			if (joined) await openJoined(page);
			await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThan(1);
			await namesEpisode(page, CONTINUE_EPISODE);
			if (joined) {
				// Before the split, Next names 7 and goes on to where 7
				// begins, in the same stream.
				const next = page.locator('button[aria-label="Next episode"]');
				await expect(next).toContainText(`Ep ${LATER}`);
				const address = page.url();
				await next.click();
				await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(SPLIT);
				await namesEpisode(page, LATER);
				expect(page.url()).toBe(address);
				await seek(page, 0);
				await namesEpisode(page, CONTINUE_EPISODE);
			}
			await seek(page, SPLIT + 20);
			await namesEpisode(page, joined ? LATER : CONTINUE_EPISODE);
			if (joined) {
				// Past the split, Previous names the file's own episode and
				// goes back to the file's start, in the same stream.
				const previous = page.locator('button[aria-label="Previous episode"]');
				await expect(previous).toContainText(`Ep ${CONTINUE_EPISODE}`);
				await previous.click();
			} else {
				await seek(page, 0);
			}
			await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeLessThan(SPLIT);
			await namesEpisode(page, CONTINUE_EPISODE);
			if (joined) {
				// A press on 7's card seeks to where 7 begins, in the same
				// stream; one on the card playing does nothing; one on 6's
				// goes back to the file's start.
				const address = page.url();
				await card(page, LATER).click();
				await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThanOrEqual(SPLIT);
				await namesEpisode(page, LATER);
				await card(page, LATER).click();
				await page.waitForTimeout(500);
				expect(await playhead(page)).toBeGreaterThanOrEqual(SPLIT);
				await card(page, CONTINUE_EPISODE).click();
				await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeLessThan(SPLIT);
				await namesEpisode(page, CONTINUE_EPISODE);
				expect(page.url()).toBe(address);
			}
		} finally {
			await stopApp(app);
			host.close();
		}
	});
}

test(`the player: handed to the external player past the split, a press on ${CONTINUE_EPISODE}'s card brings the stream back at the file's start`, async () => {
	test.setTimeout(120_000);
	const host = await clipServer();
	const { app, page, profile } = await launch();
	try {
		const play = await routeRealPlay(page, {
			profile,
			settings,
			stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
		});
		await routeSeven(page);
		await playFromContinue(page, play);
		await openJoined(page);
		await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThan(1);
		await seek(page, SPLIT + 20);
		await namesEpisode(page, LATER);
		const address = page.url();
		const plays = play.seeded.length;

		// Hand it to the external player: the mp4 is let go of. The stub
		// answers that the player did not start, which the app says.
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
		await page.keyboard.press('Escape');
		await expect(dialog).toHaveCount(0);
		// Let go of past the split, it is still named 7.
		await namesEpisode(page, LATER);

		// 6's card brings the stream back, at the file's start, and plays
		// it: no new play is asked, and the address stays.
		await card(page, CONTINUE_EPISODE).click();
		await expect.poll(src, { timeout: 15_000 }).toContain('/s/');
		await expect
			.poll(
				() =>
					page.evaluate(
						() => (document.querySelector('.player-video-slot video') as HTMLVideoElement).paused
					),
				{ timeout: 30_000 }
			)
			.toBe(false);
		await expect.poll(() => playhead(page), { timeout: 30_000 }).toBeGreaterThan(0);
		expect(await playhead(page)).toBeLessThan(SPLIT);
		await namesEpisode(page, CONTINUE_EPISODE);
		expect(page.url()).toBe(address);
		expect(play.seeded.length).toBe(plays);
	} finally {
		await stopApp(app);
		host.close();
	}
});
