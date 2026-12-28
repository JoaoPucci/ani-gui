/**
 * Where Continue and Next go, in each state of the video sources'
 * rollout switch, on the packaged app.
 *
 * The pages do not work out the episode a viewer goes to: they ask the
 * backend's steps route (`POST /api/availability/steps`,
 * backend/src/offer/steps.rs), which answers from what the page holds
 * and nothing else, whichever way the app finds video. This file holds
 * that in both states, through the three places a viewer meets it: the
 * home page's Continue card, the show page's Continue button, and the
 * player's step to the next episode. Each is the episode after the
 * history's last (5), with the show's twelve episodes all playable.
 * Two more play the end of what can be played, the last episode of a
 * finished show and the last aired episode of an airing show its
 * source lists further: the page asks under the count, clamped to what
 * has aired, and the backend's route answers Next shut there.
 *
 * The steps route is the backend's own in every spec (stubs.ts lets it
 * through). Everything else the pages ask is stubbed as in
 * real-play.ts. On the show page, the show's check is answered in the
 * shape the backend gives in each state; the offer says nothing of
 * where the viewer goes, so the Continue button is the steps route's
 * alone. The player's test answers the check as real-play.ts does, in
 * the released shape in both states: what the player asks the steps
 * route with is the count and extras, which both shapes carry alike.
 *
 * The last specs take the steps route away, as a backend out of reach
 * would be: the request is refused before it leaves (`abort`), since
 * `answer` sends this route on to the backend whatever a spec says, or
 * it is taken and never answered, as a backend that hangs would leave
 * it. A page that cannot ask where the viewer goes says so in place,
 * and a click on it says so rather than doing nothing; once the route
 * is back, it goes where the backend says.
 *
 * Off is the default, no flags file named. On is a file signed by the
 * test-run key, which only a test-run build trusts
 * (flags/video_sources.spec.ts).
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page, Route } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from '../flags-file';
import { continueHistory, continueKitsuEpisode6, continueKitsuMatch } from '../fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, routerReady, stopApp } from '../launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from '../real-play';
import { answer } from '../stubs';

const FLAG = 'video_sources';
const clip = path.join(__dirname, '..', 'fixtures', 'mp4', 'clip.mp4');
const settings = { locale: 'en', use_custom_player_controls: true };

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Launch the app on a scratch profile with replays on, the switch in
 *  the state `on` names, and check the window was opened with it. */
async function launch(on: boolean): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-steps-'));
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

/** The show's check as the backend answers it in each state: off, the
 *  released answer; on, the sources' offer. */
function checked(on: boolean) {
	const released = { available: true, episode_count: 12, extra_episodes: [] };
	if (!on) return released;
	return {
		...released,
		known_upto: 12,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: 'r12'
	};
}

/** Over real-play.ts's stubs: the show's check in `on`'s shape, and the
 *  history row the show page reads for it. */
async function routeShow(page: Page, on: boolean) {
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/availability') return j(checked(on));
		if (p === `/api/history/by-kitsu/${continueKitsuMatch.id}`) return j(continueHistory[0]);
		return r.fallback();
	});
}

/** Takes the steps route away until the returned function puts it
 *  back; `refused()` counts the questions refused meanwhile. */
async function stepsDown(page: Page): Promise<{ refused: () => number; back: () => Promise<void> }> {
	let refused = 0;
	const glob = '**/api/availability/steps';
	const handler = async (r: Route) => {
		refused += 1;
		await r.abort('connectionrefused');
	};
	await page.route(glob, handler);
	return { refused: () => refused, back: () => page.unroute(glob, handler) };
}

/** Takes the steps route and never answers it, as a backend that hangs
 *  would, until the returned function puts the route back. */
async function stepsHung(page: Page): Promise<{ taken: () => number; back: () => Promise<void> }> {
	let taken = 0;
	let release!: () => void;
	const released = new Promise<void>((r) => (release = r));
	const glob = '**/api/availability/steps';
	const handler = async (r: Route) => {
		taken += 1;
		await released;
		// The page gave the request up long before: nothing is left to end.
		await r.abort('connectionrefused').catch(() => {});
	};
	await page.route(glob, handler);
	return {
		taken: () => taken,
		back: async () => {
			await page.unroute(glob, handler);
			release();
		}
	};
}

/** What a page says when a click needed where the viewer goes and the
 *  backend could not be asked. */
const COULD_NOT_CHECK = "Couldn't check right now. Try again in a moment.";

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

/** One answer of the steps route, with the ask it answered. */
type Answered = { ask: Record<string, unknown>; answer: Record<string, unknown> };

/** Every answer the backend's steps route gave the player, with the
 *  ask it answered: the route is the backend's own (stubs.ts), so this
 *  reads what it said, not a stub. */
function playerSteps(page: Page): Answered[] {
	const seen: Answered[] = [];
	page.on('response', async (response) => {
		if (new URL(response.url()).pathname !== '/api/availability/steps') return;
		if (response.request().method() !== 'POST') return;
		try {
			const body = JSON.parse(response.request().postData() ?? '{}') as { asks?: unknown[] };
			const asks = body.asks ?? [];
			const steps = ((await response.json()) as { steps?: unknown[] }).steps ?? [];
			asks.forEach((ask, i) => {
				const a = ask as Record<string, unknown>;
				if (a.playing !== undefined && a.playing !== null) {
					seen.push({ ask: a, answer: steps[i] as Record<string, unknown> });
				}
			});
		} catch {
			// A request the page gave up on carries no answer.
		}
	});
	return seen;
}

/** The arrows the player draws: Previous open onto `previous`, Next
 *  naming `next` and shut. What the backend answered is read apart
 *  ({@link answeredUnder}). */
async function shutAt(page: Page, previous: number, next: number) {
	const nav = page.getByRole('group', { name: 'Episode navigation' });
	const back = nav.getByRole('button', { name: 'Previous episode' });
	await expect(back).toHaveText(new RegExp(`Ep ${previous}\\b`), { timeout: 30_000 });
	await expect(back).toBeEnabled({ timeout: 30_000 });
	const on = nav.getByRole('button', { name: 'Next episode' });
	await expect(on).toHaveText(new RegExp(`Ep ${next}\\b`));
	await expect(on).toBeDisabled();
}

/** The backend's last answer to the player's ask from `episode` under
 *  `cap`, once it is read. */
async function answeredUnder(seen: Answered[], episode: number, cap: number) {
	const last = () => seen.filter((s) => s.ask.playing === episode && s.ask.cap === cap).at(-1);
	await expect.poll(() => last() !== undefined, { timeout: 30_000 }).toBe(true);
	return last()!.answer.around as { previous: unknown; next: unknown };
}

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';

	test(`${FLAG} ${state}: the show page's Continue goes to the episode after the last watched`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			await routeShow(page, on);
			await follow(page, `/anime/${continueKitsuMatch.id}`);
			await expect(page.getByRole('button', { name: /Continue · Episode 6/ })).toBeVisible({
				timeout: 30_000
			});
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: Continue plays the next episode, and the player's Next steps past it`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			// The play Next asks for is recorded and answered as a site that
			// cannot be reached: what is under test is which episode it asks.
			const asked: string[] = [];
			await page.route('**/api/play**', async (r) => {
				const u = new URL(r.request().url());
				if (u.pathname !== '/api/play' && u.pathname !== '/api/play/stream') return r.fallback();
				const episode =
					u.pathname === '/api/play/stream'
						? u.searchParams.get('episode')
						: String((JSON.parse(r.request().postData() ?? '{}') as { episode?: unknown }).episode ?? '');
				if (episode === String(play.episode)) return r.fallback();
				asked.push(episode ?? '');
				return answer(r, {
					status: 503,
					contentType: 'application/json',
					body: JSON.stringify({ key: 'error.network.unreachable', kind: 'network' })
				});
			});
			await playFromContinue(page, play);
			const nav = page.getByRole('group', { name: 'Episode navigation' });
			await expect(nav.getByRole('button', { name: 'Previous episode' })).toHaveText(/Ep 5/, {
				timeout: 30_000
			});
			const next = nav.getByRole('button', { name: 'Next episode' });
			await expect(next).toHaveText(/Ep 7/);
			await expect(next).toBeEnabled({ timeout: 30_000 });
			await next.click();
			await expect.poll(() => asked, { timeout: 30_000 }).toContain('7');
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: at the last episode of a finished show, the backend shuts Next and the player draws it shut`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			// The card's episode, 6, is the show's last.
			const finale = { ...continueKitsuMatch, episode_count: 6 };
			const play = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' },
				show: { match: finale, episode: continueKitsuEpisode6 }
			});
			const seen = playerSteps(page);
			await playFromContinue(page, play);
			await shutAt(page, 5, 7);
			// The page asked under the show's count, and the backend's own
			// route answered Next shut.
			const around = await answeredUnder(seen, 6, 6);
			expect(around.next).toEqual({ episode: 7, open: false });
			expect(around.previous).toEqual({ episode: 5, open: true });
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: at the last aired episode of an airing show, the backend shuts Next though the source lists more`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			// Twelve listed and playable; six aired, the card's the last.
			const airing = { ...continueKitsuMatch, status: 'current' };
			const play = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' },
				show: { match: airing, episode: continueKitsuEpisode6 }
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
			const seen = playerSteps(page);
			await playFromContinue(page, play);
			await shutAt(page, 5, 7);
			// The page asked under the aired count, not the source's twelve,
			// and the backend's own route answered Next shut.
			const around = await answeredUnder(seen, 6, 6);
			expect(around.next).toEqual({ episode: 7, open: false });
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: auto-play stops before an episode the check holds back${on ? ', and says so' : ''}`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const play = await routeRealPlay(page, {
				profile,
				settings: { ...settings, auto_play_next: true },
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			// The check: six play, and seven on exist and are held back, in
			// the sources' shape in both states. Either way Next is shut at
			// seven.
			await page.route('**/api/availability', async (r) => {
				const body = {
					available: true,
					episode_count: 6,
					extra_episodes: [],
					known_upto: 12,
					also_playable: [],
					withheld: [{ from: 7, to: 12, reason: 'not_hosted_yet' }],
					pending: false,
					revision: 'r6'
				};
				return answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			});
			// Any play past the card's is recorded and refused: none is asked.
			const asked: string[] = [];
			await page.route('**/api/play**', async (r) => {
				const u = new URL(r.request().url());
				if (u.pathname !== '/api/play' && u.pathname !== '/api/play/stream') return r.fallback();
				const episode =
					u.pathname === '/api/play/stream'
						? u.searchParams.get('episode')
						: String((JSON.parse(r.request().postData() ?? '{}') as { episode?: unknown }).episode ?? '');
				if (episode === String(play.episode)) return r.fallback();
				asked.push(episode ?? '');
				return answer(r, {
					status: 503,
					contentType: 'application/json',
					body: JSON.stringify({ key: 'error.network.unreachable', kind: 'network' })
				});
			});
			await playFromContinue(page, play);
			const next = page
				.getByRole('group', { name: 'Episode navigation' })
				.getByRole('button', { name: 'Next episode' });
			await expect(next).toHaveText(/Ep 7/, { timeout: 30_000 });
			await expect(next).toBeDisabled();
			// The episode plays to its end.
			await page.evaluate(async () => {
				const v = document.querySelector<HTMLVideoElement>('.player-video-slot video');
				if (!v) throw new Error('no video in the player slot');
				if (v.readyState < 1) {
					await new Promise((r) => v.addEventListener('loadedmetadata', r, { once: true }));
				}
				v.currentTime = Math.max(0, v.duration - 0.2);
				await v.play();
			});
			const ended = () =>
				page.evaluate(
					() => document.querySelector<HTMLVideoElement>('.player-video-slot video')?.ended
				);
			await expect.poll(ended, { timeout: 30_000 }).toBe(true);
			// The toast draws its words twice, once for the eye and once for
			// a screen reader: the toast is what is looked for.
			const notice = page.locator('.toast', {
				hasText: "Episode 7 can't be played right now. Try again in a few minutes."
			});
			if (on) {
				await expect(notice).toBeVisible({ timeout: 15_000 });
			} else {
				// Past the end's wait for the settings, it has said nothing at
				// all.
				await page.waitForTimeout(6_000);
				await expect(page.locator('.toast')).toHaveCount(0);
			}
			expect(asked).not.toContain('7');
			expect(page.url()).toMatch(/[?&]episode=6(&|$)/);
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the show page's Play says it could not check, and a click says so`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			await routeShow(page, on);
			const steps = await stepsDown(page);
			await follow(page, `/anime/${continueKitsuMatch.id}`);
			// Past its short waits: a plain Play, never an episode, and the
			// line saying it could not check.
			const play = page.getByRole('button', { name: /Couldn't check right now/ });
			await expect(play).toBeVisible({ timeout: 30_000 });
			await expect(play).toContainText(/^\W*Play\b/);
			await expect(play).not.toContainText(/Episode/);
			expect(steps.refused()).toBeGreaterThanOrEqual(4);
			await play.click();
			await expect(page.getByText(COULD_NOT_CHECK).first()).toBeVisible({ timeout: 30_000 });
			expect(page.url()).not.toMatch(/\/play\//);
			// The route is back: the page asks again by itself, and Play
			// names where it goes.
			await steps.back();
			await expect(page.getByRole('button', { name: /Continue · Episode 6/ })).toBeVisible({
				timeout: 30_000
			});
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the show page's Play gives a backend that never answers up, and says it could not check`, async () => {
		test.setTimeout(200_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			await routeShow(page, on);
			const steps = await stepsHung(page);
			await follow(page, `/anime/${continueKitsuMatch.id}`);
			// Each ask is given up past its bound, and asked again on the
			// short waits: then a plain Play, and the line saying so.
			const play = page.getByRole('button', { name: /Couldn't check right now/ });
			await expect(play).toBeVisible({ timeout: 60_000 });
			await expect(play).not.toContainText(/Episode/);
			expect(steps.taken()).toBeGreaterThanOrEqual(4);
			await play.click();
			await expect(play).toHaveAttribute('aria-busy', 'true');
			await expect(page.getByText(COULD_NOT_CHECK).first()).toBeVisible({ timeout: 60_000 });
			await expect(play).not.toHaveAttribute('aria-busy', 'true');
			expect(page.url()).not.toMatch(/\/play\//);
			await steps.back();
			await expect(page.getByRole('button', { name: /Continue · Episode 6/ })).toBeVisible({
				timeout: 30_000
			});
		} finally {
			host.close();
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: a Continue card says it could not check, and plays once the backend answers`, async () => {
		test.setTimeout(120_000);
		const host = await clipServer();
		const { app, page, profile } = await launch(on);
		try {
			const real = await routeRealPlay(page, {
				profile,
				settings,
				stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
			});
			const steps = await stepsDown(page);
			const strip = page.getByRole('region', { name: /continue watching/i });
			const card = strip.getByRole('button').first();
			await expect(card).toBeVisible({ timeout: 30_000 });
			// The cards' question has failed past its short waits.
			await expect.poll(steps.refused, { timeout: 30_000 }).toBeGreaterThanOrEqual(4);
			// The card draws what it knows, never a skeleton: no episode,
			// and a line saying it could not check.
			await expect(card).toContainText("Couldn't check right now", { timeout: 30_000 });
			await expect(card).not.toHaveAttribute('aria-busy', 'true');
			await expect(card).not.toContainText(/\bEP\b|Episode/);
			const before = steps.refused();
			await card.click();
			await expect(page.getByText(COULD_NOT_CHECK).first()).toBeVisible({ timeout: 30_000 });
			// The click asked for its own answer, and opened nothing.
			expect(steps.refused()).toBeGreaterThan(before);
			expect(page.url()).not.toMatch(/\/play\//);
			expect(real.seeded).toEqual([]);
			await steps.back();
			await card.click();
			await page.waitForURL(/\/play\//, { timeout: 30_000 });
		} finally {
			host.close();
			await stopApp(app);
		}
	});
}
