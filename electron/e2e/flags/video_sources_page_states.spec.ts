/**
 * What the pages draw of the video sources' answers, in each state of
 * the rollout switch, on the packaged app.
 *
 * One show, 9101: episodes 1–4 play, 5 is a hole nobody has, 6–10 play
 * past it, 11 and 12 are held by a source that did not answer, and the
 * file at 1 holds episodes 1 and 2. A second show, 9102, is kept as
 * having no video. The history says episode 4 of 9101 was watched, to
 * Home and to the show page alike.
 *
 * With the switch on:
 * - the show page draws one "1–2" tile for the file, and the hole as an
 *   episode that cannot be played right now, with "Check again", which
 *   a click checks again, the page staying put to say it still cannot;
 * - search keeps 9102 where it stands, marked "No video", its poster
 *   stepped back and the larger one hover shows kept away, and so do the
 *   search box's live results;
 * - the Continue card names episode 5, dimmed, "Can't be played right
 *   now" (episode 4 was watched), and the show page's Play names it too,
 *   marked the same way;
 * - the show page's download window reaches episode 10, past the hole,
 *   and the player's All, on episode 3, as far;
 * - the player opened on a dub play the self-check caught shows the slip
 *   under the player, and "Look for the dub" ends on the subtitles when
 *   no source has a dub;
 * - the player's own episode row draws the hole as held too, and a click
 *   on it checks again and says the episode still cannot be played.
 * With it off every page draws as released, and the player's All goes as
 * far as the show page's there too.
 *
 * The pages' requests are stubbed, the steps route excepted, which is the
 * backend's own. No play reaches a site: the play stream is answered
 * here.
 *
 * With ANI_GUI_E2E_SHOTS naming a directory, each state is also shot in
 * the four locales at 960×600 and 1440×900, into that directory.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Locator, Page, Route } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from '../flags-file';
import { appInfo, continueKitsuMatch, defaultSettings } from '../fixtures/kitsu';
import {
	appWindow,
	launchPackagedApp,
	packagedBinary,
	remountFirstPage,
	routerReady,
	stopApp
} from '../launch';
import { answer } from '../stubs';

const FLAG = 'video_sources';
const SHOW_ID = '9101';
const GONE_ID = '9102';
const TITLE = 'Continue Test Show';
const LOCALES = ['en', 'pt-BR', 'es-419', 'ru'] as const;
const SIZES = [
	{ width: 960, height: 600 },
	{ width: 1440, height: 900 }
] as const;
const SHOTS = process.env.ANI_GUI_E2E_SHOTS ?? null;

const show = { ...continueKitsuMatch, id: SHOW_ID, poster_image: null };
const gone = {
	...continueKitsuMatch,
	id: GONE_ID,
	slug: 'gone-show',
	canonical_title: 'Gone Show',
	english_title: 'Gone Show',
	titles: { en_jp: 'Gone Show' },
	start_date: '1997-04-01',
	// Two sizes, so its search card draws the hover poster over the
	// other.
	poster_image: {
		medium: 'https://media.invalid/gone-poster/medium.jpg',
		large: 'https://media.invalid/gone-poster/large.jpg'
	}
};
/** A 1×1 PNG: the picture the no-video show's posters are answered with. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);
const history = [{ id: 'row-1', ep_no: '4', title: TITLE }];
const episodes = Array.from({ length: 12 }, (_, i) => ({
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`,
	thumbnail: null,
	synopsis: null,
	season_number: null,
	length: 24,
	airdate: '2024-01-12'
}));

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The show's check as the backend answers it in each state. */
function checked(on: boolean, kitsuId: string | undefined) {
	if (kitsuId === GONE_ID) return { available: false, episode_count: null, extra_episodes: [] };
	if (!on) return { available: true, episode_count: 4, extra_episodes: [] };
	return {
		available: true,
		episode_count: 4,
		extra_episodes: [],
		known_upto: 12,
		also_playable: [{ from: 6, to: 10 }],
		withheld: [
			{ from: 5, to: 5, reason: 'not_hosted_yet' },
			{ from: 11, to: 12, reason: 'source_unreachable' }
		],
		joined: [{ first: 1, last: 2, secs: 2866 }],
		pending: false,
		revision: 'r4'
	};
}

/** A play stream's one event, as the backend sends it. */
function streamOf(route: Route, event: 'done' | 'error', data: unknown) {
	return answer(route, {
		status: 200,
		contentType: 'text/event-stream',
		body: `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
	});
}

/** Every request the pages make, answered for `on` in `locale`. Counts
 *  the reads of a play's dub check. */
async function routePages(
	page: Page,
	on: boolean,
	locale: string
): Promise<{ dubChecks: number; playerChecks: number }> {
	let homeAsked: (() => void) | null = null;
	const asked = { dubChecks: 0, playerChecks: 0 };
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		const body = () => JSON.parse(r.request().postData() ?? '{}') as Record<string, unknown>;
		if (p === '/api/availability/steps') return r.continue();
		if (p === '/api/home/hero') return r.continue();
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') {
			return j({
				...defaultSettings,
				locale,
				mode: 'dub',
				use_custom_player_controls: true
			});
		}
		if (p === '/api/kitsu/trending-anilist' || p === '/api/kitsu/top-rated') return j([]);
		if (p.startsWith('/api/image')) {
			return (u.searchParams.get('url') ?? '').includes('gone-poster')
				? answer(r, { status: 200, contentType: 'image/png', body: PIXEL })
				: answer(r, { status: 503 });
		}
		if (p === '/api/history') {
			homeAsked?.();
			return j(history);
		}
		if (p === '/api/watched-at') return j({ 'row-1': 1_700_000_000 });
		// The show page reads the same row: its Play goes on from it.
		if (p === `/api/history/by-kitsu/${SHOW_ID}`) return j({ ...history[0], kitsu_id: SHOW_ID });
		if (p.startsWith('/api/allmanga-kitsu-map/')) return j(SHOW_ID);
		if (p.startsWith('/api/kitsu/anime/')) return j(p.endsWith(GONE_ID) ? gone : show);
		if (p.startsWith('/api/kitsu/episodes/')) {
			return j(u.searchParams.get('page') === '2' ? [] : episodes);
		}
		if (p.startsWith('/api/kitsu/airing/')) {
			return j({
				aired: null,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			});
		}
		if (p === '/api/kitsu/search') return j([show, gone]);
		if (p === '/api/kitsu/search/page') return j({ hits: [show, gone], next_offset: null });
		if (p === '/api/availability/batch') {
			return j({ cached: { [GONE_ID]: false }, playable_episode_counts: {} });
		}
		if (p === '/api/availability') {
			// A page's own check; Home's Continue probes ask in the
			// background.
			if (body().background !== true) asked.playerChecks += 1;
			return j(checked(on, body().kitsu_id as string | undefined));
		}
		if (p === '/api/play/dub-check') {
			asked.dubChecks += 1;
			return j({ state: 'caught' });
		}
		if (p === '/api/play/stream') {
			// The look for the dub: none anywhere, then the subtitles.
			if (u.searchParams.get('mode') === 'dub') {
				return streamOf(r, 'error', {
					kind: 'no_dub',
					key: 'error.play.no_dub',
					sub_served: true
				});
			}
			return streamOf(r, 'done', {
				session_id: 's-sub',
				media_url: 'http://127.0.0.1:9/clip.mp4',
				media_kind: 'mp4',
				subtitles: []
			});
		}
		if (p.startsWith('/api/aniskip/')) return j([]);
		return j(null);
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
	return asked;
}

async function launch(on: boolean, locale = 'en') {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-states-'));
	// The page's locale is the profile's, read at launch.
	const config = path.join(profile, 'config', 'ani-gui');
	fs.mkdirSync(config, { recursive: true });
	fs.writeFileSync(path.join(config, 'config.toml'), `locale = "${locale}"\n`);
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
	expect(await page.evaluate(() => window.aniGui?.flags)).toMatchObject({
		[FLAG]: on
	});
	const asked = await routePages(page, on, locale);
	return { app, page, asked };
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

/** Resizes the window and waits until the page has kept the size. */
async function resize(app: ElectronApplication, page: Page, width: number, height: number) {
	const win = await app.browserWindow(page);
	let held = 0;
	for (let i = 0; i < 100; i++) {
		const ok = await page.evaluate(
			(s) => window.innerWidth === s.width && window.innerHeight === s.height,
			{ width, height }
		);
		held = ok ? held + 1 : 0;
		if (held === 5) return;
		if (!ok) {
			await win.evaluate(
				(w, size) => {
					if (w.isMaximized()) w.unmaximize();
					w.setContentSize(size.width, size.height);
				},
				{ width, height }
			);
		}
		await page.waitForTimeout(200);
	}
	throw new Error(`the window never held ${width}x${height}`);
}

/** Scrolls what `target` finds to the middle of the window, again if
 *  the page draws it anew meanwhile. */
async function centre(target: Locator) {
	await expect(target).toBeVisible({ timeout: 30_000 });
	await expect(async () => {
		await target.evaluate((el) => el.scrollIntoView({ block: 'center' }));
	}).toPass({ timeout: 10_000 });
}

const tile = (page: Page, n: number) => page.locator(`li[data-ep-num="${n}"] button`).first();

async function showPage(page: Page) {
	await follow(page, `/anime/${SHOW_ID}`);
	await expect(tile(page, 4)).toBeVisible({ timeout: 30_000 });
}

async function searchPage(page: Page) {
	await follow(page, '/search?q=show');
	await expect(page.locator(`li.card[data-card-id="${GONE_ID}"]`)).toBeVisible({
		timeout: 30_000
	});
}

/** Puts the page at rest: the pointer on the window's top-left corner,
 *  over no card, and focus on nothing. Where the pointer sits otherwise
 *  is the machine's (a headless display parks it mid-screen, over
 *  whatever card lands there), and a card under it draws its hover
 *  state. */
async function atRest(page: Page) {
	await page.mouse.move(1, 1);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

async function homePage(page: Page) {
	await follow(page, '/');
	await expect(page.locator('button.resume-card').first()).toBeVisible({
		timeout: 30_000
	});
}

async function caughtPlayer(page: Page) {
	await follow(page, `/play/${SHOW_ID}?session=s-dub&episode=3&kind=mp4&dubcheck=1`);
	await expect(page.getByTestId('dub-slip')).toBeVisible({ timeout: 30_000 });
}

for (const on of [false, true]) {
	const state = on ? 'on' : 'off';

	test(`${FLAG} ${state}: the show page draws holes, held episodes and a joined file`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await showPage(page);
			if (on) {
				await expect(tile(page, 5)).toContainText("Can't be played right now");
				await expect(tile(page, 5)).toContainText('Check again');
				await expect(tile(page, 1)).toHaveAttribute('data-joined', '1–2');
				await expect(page.locator('li[data-ep-num="2"]')).toHaveCount(0);
				await expect(tile(page, 7)).not.toContainText("Can't be played right now");
			} else {
				await expect(tile(page, 5)).toContainText('Not listed yet');
				await expect(tile(page, 1)).not.toHaveAttribute('data-joined', /.*/);
				await expect(page.locator('li[data-ep-num="2"]')).toHaveCount(1);
			}
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the show page's Play names the episode Continue names`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await showPage(page);
			const play = page.locator('.actions button.btn-glass').first();
			if (on) {
				// Four was watched: Play names five, as the Continue card
				// does, marked as its tile is.
				await expect(play).toContainText('Continue · Episode 5', { timeout: 30_000 });
				await expect(play).toContainText("Can't be played right now");
				await expect(play).toContainText('Check again');
			} else {
				// Four was watched, the last the count holds: Play replays it,
				// and says nothing else.
				await expect(play).toHaveText(/^▸\s*Replay · Episode 4$/, { timeout: 30_000 });
			}
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: a click on the show page's held tile checks again and stays put`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await showPage(page);
			// On, the hole at 5; off, past the count of 4.
			const held = tile(page, 5);
			await expect(held).toContainText(on ? "Can't be played right now" : 'Not listed yet', {
				timeout: 30_000
			});
			await held.click();
			// The check again finds it as held as before: the notice says
			// so, and the page stays on the show.
			await expect(
				page
					.getByText(
						on
							? "Episode 5 still can't be played. Try again later."
							: 'Still not in the streaming catalogue.'
					)
					.first()
			).toBeVisible({ timeout: 30_000 });
			await expect(page).toHaveURL(new RegExp(`/anime/${SHOW_ID}([?#]|$)`));
			await expect(held).toContainText(on ? "Can't be played right now" : 'Not listed yet');
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the show page's download window reaches the runs past a gap`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await showPage(page);
			await page.locator('.actions button.btn-outline').first().click();
			// On: episodes 6 to 10 play past the hole at 5, and a range
			// across the hole skips it. Off: the window ends at the count.
			await expect(page.locator('#dl-confirm-title')).toBeVisible({ timeout: 30_000 });
			await expect(page.getByText(on ? 'all 10 episodes' : 'all 4 episodes')).toBeVisible();
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the player's download offers All as far as the show page's`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			// The two pages share the rule ($lib/download/download-top), and
			// episode 3 playing, below either count, raises neither.
			const dialog = page.locator('[role="dialog"][aria-labelledby="dl-confirm-title"]');
			const allCount = dialog
				.locator('button.dl-mode-btn', { hasText: 'All' })
				.locator('.dl-mode-num');
			await showPage(page);
			await page.locator('.actions button.btn-outline').first().click();
			const eyebrow = dialog.locator('.dl-eyebrow-value');
			await expect(eyebrow).toHaveText(on ? 'all 10 episodes' : 'all 4 episodes', {
				timeout: 30_000
			});
			await expect(allCount).toHaveText(on ? '10' : '4');
			const shown = (await allCount.textContent())?.trim() ?? '';
			await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
			await expect(dialog).toHaveCount(0);

			await follow(page, `/play/${SHOW_ID}?session=s-dub&episode=3&kind=mp4`);
			await expect(page.locator('.now-playing')).toBeVisible({ timeout: 30_000 });
			await page.locator('button[aria-label="More actions"]').click();
			await page
				.locator('#np-more-menu')
				.getByRole('menuitem', { name: 'Download', exact: true })
				.click({ timeout: 30_000 });
			// It opens on the episode playing; All names its count once the
			// player's check is in.
			await expect(allCount).toHaveText(shown, { timeout: 30_000 });
			await dialog.locator('button.dl-mode-btn', { hasText: 'All' }).click();
			await expect(eyebrow).toHaveText(`all ${shown} episodes`);
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: search keeps a show with no video, marked, or leaves it out`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			if (on) {
				await searchPage(page);
				const card = page.locator(`li.card[data-card-id="${GONE_ID}"]`);
				await expect(card).toHaveClass(/card-no-video/);
				await expect(card.locator('.card-meta')).toContainText('No video');
				// The poster steps back, and the larger one hover shows stays
				// away in every state: drawn over it, it would undo the dim.
				const poster = card.locator('.poster img:not(.poster-hover)');
				const hoverPoster = card.locator('.poster img.poster-hover');
				await expect(hoverPoster).toHaveCount(1);
				// At rest whatever the pointer was over; the assertion waits
				// out the transition back.
				await atRest(page);
				await expect(poster).toHaveCSS('opacity', '0.38');
				await expect(hoverPoster).toHaveCSS('opacity', '0');
				await card.locator('.card-link').hover();
				await expect(poster).toHaveCSS('opacity', '0.58');
				await expect(hoverPoster).toHaveCSS('opacity', '0');
				await atRest(page);
				await expect(poster).toHaveCSS('opacity', '0.38');
				await expect(page.locator(`li.card[data-card-id="${SHOW_ID}"]`)).not.toHaveClass(
					/card-no-video/
				);
				// The search box's live results mark it the same way.
				await page.locator('input[type="search"]').first().fill('show');
				await expect(page.locator('.topbar-hit-no-video')).toHaveCount(1, { timeout: 30_000 });
				await expect(page.locator('.topbar-hit-no-video')).toContainText('No video');
				await expect(page.locator('.topbar-hit')).toHaveCount(2);
			} else {
				await follow(page, '/search?q=show');
				await expect(page.locator(`li.card[data-card-id="${SHOW_ID}"]`)).toBeVisible({
					timeout: 30_000
				});
				await expect(page.locator(`li.card[data-card-id="${GONE_ID}"]`)).toHaveCount(0);
				await expect(page.locator('.card-no-video')).toHaveCount(0);
			}
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: a Continue card says when its episode cannot be played right now`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await homePage(page);
			const card = page.locator('button.resume-card').first();
			if (on) {
				await expect(card).toHaveClass(/resume-card-held/, { timeout: 30_000 });
				// Four was watched: the card names five, which is held back.
				await expect(card).toContainText('EP 5');
				await expect(card).toHaveAccessibleName(/episode 5\b/);
				await expect(card).toContainText("Can't be played right now");
				await expect(card).toContainText('Check again');
			} else {
				await expect(card).toContainText('Episode 4', { timeout: 30_000 });
				await expect(card).not.toHaveClass(/resume-card-held/);
			}
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the player's episode row holds the hole, and a click checks again`, async () => {
		test.setTimeout(120_000);
		const { app, page } = await launch(on);
		try {
			await follow(page, `/play/${SHOW_ID}?session=s-sub&episode=4&kind=mp4`);
			const held = page.locator('li[data-ep-num="5"] button.ep-card');
			await expect(held).toBeVisible({ timeout: 30_000 });
			await expect(held).toHaveClass(/ep-card-recheck/, { timeout: 30_000 });
			await expect(held).toHaveAttribute(
				'title',
				on
					? "Can't be played right now. Click to check again."
					: 'Not in the streaming catalogue yet. Click to check again.'
			);
			// The card says it in one word with the switch on; its tooltip,
			// above, keeps the sentence.
			await expect(held).toContainText(on ? 'Unavailable' : 'Not listed yet');
			await held.click();
			// The check again finds it as held as before: the notice says so
			// (drawn, and again for a screen reader), and the player stays
			// on 4.
			await expect(
				page
					.getByText(
						on
							? "Episode 5 still can't be played. Try again later."
							: 'Still not in the streaming catalogue.'
					)
					.first()
			).toBeVisible({ timeout: 30_000 });
			await expect(page).toHaveURL(/[?&]episode=4(&|$)/);
		} finally {
			await stopApp(app);
		}
	});

	test(`${FLAG} ${state}: the player says a caught dub, and where the look ends`, async () => {
		test.setTimeout(120_000);
		const { app, page, asked } = await launch(on);
		try {
			if (on) {
				await caughtPlayer(page);
				const slip = page.getByTestId('dub-slip');
				await expect(slip).toContainText('This episode is playing in Japanese.');
				await slip.getByRole('button', { name: 'Look for the dub' }).click();
				await expect(slip).toContainText('No dub for this episode. Playing with subtitles.', {
					timeout: 30_000
				});
			} else {
				const before = asked.playerChecks;
				await follow(page, `/play/${SHOW_ID}?session=s-dub&episode=3&kind=mp4&dubcheck=1`);
				await expect(page.locator('.now-playing')).toBeVisible({
					timeout: 30_000
				});
				// The player would watch the dub check as it first shows the
				// session, and asks for the show's check only once the show's
				// detail is in: once its own check has come, the dub check was
				// never asked, and no slip is drawn.
				await expect.poll(() => asked.playerChecks, { timeout: 30_000 }).toBeGreaterThan(before);
				expect(asked.dubChecks).toBe(0);
				await expect(page.getByTestId('dub-slip')).toHaveCount(0);
			}
		} finally {
			await stopApp(app);
		}
	});
}

/** Each state shot in every locale at both sizes, with the switch on;
 *  the show page with it off too, for the tile's released wording. */
test.describe('shots', () => {
	test.skip(SHOTS === null, 'ANI_GUI_E2E_SHOTS names no directory');
	for (const locale of LOCALES) {
		test(`${FLAG} shots in ${locale}`, async () => {
			test.setTimeout(600_000);
			const dir = SHOTS!;
			fs.mkdirSync(dir, { recursive: true });
			// Each shot with the pointer over no card, so a card the
			// headless display's pointer happens to rest on is not shot in
			// its hover state, nor half way out of it: transitions are
			// finished, and looping animations stopped, for the shot.
			// Focus stays: the top bar's live results close when the box
			// loses it.
			const shot = async (page: Page, name: string, size: { width: number }) => {
				await page.mouse.move(1, 1);
				await page.screenshot({
					path: path.join(dir, `${name}-${locale}-${size.width}.png`),
					animations: 'disabled'
				});
			};
			for (const on of [true, false]) {
				const { app, page } = await launch(on, locale);
				try {
					for (const size of SIZES) {
						await resize(app, page, size.width, size.height);
						await showPage(page);
						if (on) {
							await expect(tile(page, 5).locator('.ep-held-again')).toBeVisible({
								timeout: 30_000
							});
						}
						// The Play button, which names the episode Continue names.
						const play = page.locator('.actions button.btn-glass').first();
						if (on) {
							await expect(play.locator('.play-held')).toBeVisible({ timeout: 30_000 });
						}
						await centre(play);
						await shot(page, `play-${on ? 'on' : 'off'}`, size);
						await centre(tile(page, 5));
						await shot(page, `show-${on ? 'on' : 'off'}`, size);
						if (!on) continue;
						await searchPage(page);
						await shot(page, 'search', size);
						const box = page.locator('input[type="search"]').first();
						await box.fill('show');
						await expect(page.locator('.topbar-hit').nth(1)).toBeVisible({
							timeout: 30_000
						});
						await shot(page, 'topbar', size);
						await box.fill('');
						await page.keyboard.press('Escape');
						await homePage(page);
						await centre(page.locator('button.resume-card-held'));
						await shot(page, 'continue', size);
						await caughtPlayer(page);
						await centre(page.getByTestId('dub-slip'));
						await shot(page, 'slip-caught', size);
						await page.getByTestId('dub-slip').locator('button.act').click();
						await expect(page.getByTestId('dub-slip')).toHaveAttribute('data-state', 'not_found', {
							timeout: 30_000
						});
						await shot(page, 'slip-no-dub', size);
					}
				} finally {
					await stopApp(app);
				}
			}
		});
	}
});
