/**
 * A page that draws a placeholder while it reads lands without moving
 * what is already on screen.
 *
 * The cases are the places that moved when this spec was written, each
 * in the conditions that moved it (a survey of the app's placeholders
 * at three window sizes, in English, Spanish, Portuguese and Russian
 * and with DejaVu as the machine's only fonts, before the app shipped
 * its own faces; the survey itself is not part of this spec, which
 * runs only the cases below):
 *
 *   - A show's page while the show is read: its band and the poster's
 *     frame stand where the page then puts them. At the smallest
 *     window a language whose buttons wrap made the masthead's words
 *     taller than the poster, which stood at their foot and so dropped
 *     (Spanish); at a desktop size the placeholder was shorter than the
 *     window, and the page's scrollbar arriving with the page narrowed
 *     the window's width, the band's height with it.
 *   - A show's page while its availability is read: the button row's
 *     placeholder is as tall as the buttons that then stand there,
 *     wrapped as they wrap, so nothing under it moves (Spanish and
 *     Portuguese at the smallest window, and English with its letters
 *     set wider, as a wider face draws them (./wider-letters): it moved
 *     in DejaVu Sans when machines drew their own fonts).
 *   - A show's page for a show the history has watched, while where
 *     Play goes is asked: the placeholder says a plain "Play" and the
 *     button then names the episode ("Continue · Episode 9"), wider,
 *     which put Download on a row of its own at the smallest window and
 *     moved everything under the row (in every language, the video
 *     sources' switch off or on). The placeholder is laid out with the
 *     label the button will most likely name, its words not drawn, so
 *     it wraps where the button will. With the switch on, a Play that
 *     turns out held says so on a second line, and the placeholder and
 *     every Play keep room for it. Walked at the smallest window and
 *     the largest, with two moves pinned as measured: Spanish and
 *     Portuguese wrap the held words onto a third line at the smallest
 *     window, and held episodes' tiles grow (./episode-meta-fit).
 *   - A show's page while its episodes are read: the episode list's
 *     heading row is as tall without its jump field as with it, and
 *     the list's placeholder holds as many tiles as the page shows
 *     episodes there, each as tall as a tile with a one-line title, so
 *     for these episodes the list and what follows it stay.
 *   - The player while the show and its episodes are read: the row
 *     naming what plays is as tall before the show's poster arrives as
 *     after, so the episode list under it stays.
 *   - The top bar's search field, in every case, keeps its box. On the
 *     show's page and the player the trail beside it says "Anime"
 *     while the show is read and names the show once it lands, and
 *     the field gave the longer trail room by narrowing, its leading
 *     edge (the icon, the placeholder's words) moving across the bar,
 *     at the smallest window. In the other cases the show has been
 *     read already and the trail does not change.
 *
 * A case that moved only under a condition first says it holds (the
 * buttons wrapped, the masthead's words outgrew the poster, the
 * buttons are drawn wider, the scrollbar arrived with the page), so a run
 * in which nothing wrapped fails by name instead of passing without
 * having tested anything. The episodes and the player moved under no
 * condition but the read itself.
 *
 * Each case holds the read, marks where everything on the page stands
 * from the placeholder's top down, lets the read through and asserts
 * that nothing still on the page moved, naming what did and by how
 * much, then that the search field kept its box. A placeholder is
 * replaced, not moved: what it drew is not
 * compared, except the band and the poster's frame on a show's page,
 * which stand in for the page's own and are compared by place.
 *
 * Every API request is stubbed; nothing leaves the machine.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	appInfo,
	continueKitsuEpisode6,
	defaultSettings,
	topRated,
	trending
} from './fixtures/kitsu';
import { SWITCH_STATES, expectSwitch, sourcesSwitch } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { answer } from './stubs';
import { widened, widerLetters, WIDER_EM } from './wider-letters';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const show = {
	...topRated[0],
	id: '42',
	canonical_title: 'Saga: Second Arc',
	subtype: 'TV',
	episode_count: 12
};
const episodes = Array.from({ length: 12 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));
/** A show one episode past a page: its second page holds two. */
const shortShow = { ...show, id: '43', canonical_title: 'Saga: Third Arc', episode_count: 14 };
const shortEpisodes = Array.from({ length: 14 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep43-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));
const similar = [
	'Cowboy Bebop',
	'Monster',
	'Mushishi',
	'Vinland Saga',
	'Steins;Gate',
	'Frieren'
].map((title, i) => ({
	...trending[0],
	id: String(400 + i),
	canonical_title: title,
	subtype: 'TV'
}));

/** The reads a case holds, let through together. */
class Held {
	private paths: RegExp[] = [];
	private open: () => void = () => {};
	private gate: Promise<void> = Promise.resolve();
	asked = 0;
	hold(paths: RegExp[]) {
		this.paths = paths;
		this.asked = 0;
		this.gate = new Promise((r) => (this.open = r));
	}
	release() {
		this.paths = [];
		this.open();
	}
	holds(p: string) {
		return this.paths.some((r) => r.test(p));
	}
	wait() {
		return this.gate;
	}
}

type Launch = {
	locale: string;
	wider?: boolean;
	/** The video sources' rollout switch: off unless said. */
	on?: boolean;
	/** The last episode the history has watched of the show, and the
	 *  count the catalogue answers for it (12 unless said). */
	watched?: number;
	count?: number;
};

async function launchOnce(held: Held, l: Launch, onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-land-in-place-${process.pid}-${Date.now()}`);
	fs.mkdirSync(path.join(tmp, 'config', 'ani-gui'), { recursive: true });
	fs.writeFileSync(path.join(tmp, 'config', 'ani-gui', 'config.toml'), `locale = "${l.locale}"\n`);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		XDG_STATE_HOME: path.join(tmp, 'state'),
		XDG_CONFIG_HOME: path.join(tmp, 'config'),
		XDG_CACHE_HOME: path.join(tmp, 'cache'),
		XDG_DATA_HOME: path.join(tmp, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
	const app = await launchPackagedApp(env, { profile: tmp, ...sourcesSwitch(tmp, l.on ?? false) });
	onLaunch(app);
	const page = await appWindow(app);
	await expectSwitch(page, l.on ?? false);
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (b: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(b) });
		if (held.holds(p)) {
			held.asked += 1;
			await held.wait();
		}
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, locale: l.locale });
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === `/api/kitsu/anime/${show.id}`) return j(show);
		if (p === `/api/kitsu/episodes/${show.id}`) return j(episodes);
		if (p === `/api/kitsu/anime/${shortShow.id}`) return j(shortShow);
		// Kitsu's pages are 20 episodes long: all 14 are on its first.
		if (p === `/api/kitsu/episodes/${shortShow.id}`) {
			const kitsuPage = new URL(r.request().url()).searchParams.get('page') ?? '1';
			return j(kitsuPage === '1' ? shortEpisodes : []);
		}
		if (p === `/api/kitsu/franchise/${shortShow.id}/first-hop`) return j({ signal: 'none' });
		if (p === '/api/availability') {
			const short = /"43"/.test(r.request().postData() ?? '');
			return j({
				available: true,
				episode_count: short ? 14 : (l.count ?? 12),
				extra_episodes: []
			});
		}
		if (p === '/api/kitsu/search') return j(similar);
		if (p === `/api/kitsu/franchise/${show.id}/first-hop`) return j({ signal: 'none' });
		if (p === '/api/history') return j([]);
		if (p === `/api/history/by-kitsu/${show.id}` && l.watched) {
			return j({
				ep_no: String(l.watched),
				id: 'source:saga-second-arc',
				title: show.canonical_title,
				kitsu_id: show.id
			});
		}
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/update-check') return answer(r, { status: 204 });
		if (p.startsWith('/api/play/stream')) return answer(r, { status: 503 });
		return j(null);
	});
	const home = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	await page.locator('main.content').waitFor();
	return { app, page };
}

async function launch(held: Held, l: Launch) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(held, l, (app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				if (dead) await stopDeadApp(dead);
			}
		}
	);
}

/** Resizes the window and waits until the page has held the size for
 *  five looks in a row (the app's own maximize can land late). */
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

/** Follows `href` inside the app, as a press on a link would. */
async function follow(page: Page, href: string) {
	await page.evaluate((to) => {
		const a = document.createElement('a');
		a.href = to;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
	await expect.poll(() => new URL(page.url()).pathname).toBe(href.split('?')[0]);
}

/** Waits until nothing with an end is still animating. */
async function settled(page: Page) {
	await expect
		.poll(() =>
			page.evaluate(() =>
				document
					.getAnimations()
					.every(
						(a) =>
							a.playState !== 'running' ||
							!Number.isFinite(Number(a.effect?.getComputedTiming().endTime))
					)
			)
		)
		.toBe(true);
}

/** Notes where every box that paints something stands, from the top
 *  of `from`'s first match down. */
function mark(page: Page, from: string) {
	return page.evaluate((sel) => {
		const top = document.querySelector(sel)!.getBoundingClientRect().top + window.scrollY;
		const marks = new Map<Element, { x: number; y: number; h: number }>();
		for (const el of document.querySelectorAll('main *')) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0 || r.top + window.scrollY < top - 0.5) continue;
			// A box that draws nothing of its own (no words, no fill, no
			// border, no image) is not seen to move.
			const css = getComputedStyle(el);
			const words = [...el.childNodes].some(
				(n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== ''
			);
			const fill = css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.backgroundImage !== 'none';
			const edge = parseFloat(css.borderTopWidth) > 0 || parseFloat(css.borderBlockEndWidth) > 0;
			const image = ['IMG', 'SVG', 'svg', 'VIDEO', 'INPUT', 'BUTTON'].includes(el.tagName);
			if (!(words || fill || edge || image) || css.visibility === 'hidden') continue;
			marks.set(el, { x: r.left, y: r.top + window.scrollY, h: r.height });
		}
		(window as unknown as { __marks: typeof marks }).__marks = marks;
		// Where what the marking started from ended: what a row's growth
		// moves stood below it.
		(window as unknown as { __rowEnd: number }).__rowEnd =
			document.querySelector(sel)!.getBoundingClientRect().bottom + window.scrollY;
		return marks.size;
	}, from);
}

/** A move a case is known to make: what stood below the box the
 *  marking started from moves down by `row`, pinned as measured; and,
 *  with `heldTiles`, what stood below a row of episode tiles holding
 *  one that turns out held moves down by as much as that tile grew,
 *  for each such row above it (how much a held tile may grow is
 *  ./episode-meta-fit's to pin). */
type Pinned = { row: number; heldTiles: boolean };
const STAYS: Pinned = { row: 0, heldTiles: false };

/** What moved since `mark` other than as pinned, among the boxes still
 *  on the page. */
function moved(page: Page, pinned: Pinned = STAYS) {
	return page.evaluate((pin: Pinned) => {
		const { __marks: marks, __rowEnd: rowEnd } = window as unknown as {
			__marks: Map<Element, { x: number; y: number; h: number }>;
			__rowEnd: number;
		};
		// Where each row holding a tile that turns out held ended when
		// marked, and how much that tile grew.
		const heldRows = new Map<number, number>();
		for (const [el, was] of marks) {
			if (
				pin.heldTiles &&
				el.isConnected &&
				el.matches('.ep-tile') &&
				el.querySelector('.ep-held-label')
			) {
				const end = Math.round(was.y + was.h);
				const grew = el.getBoundingClientRect().height - was.h;
				heldRows.set(end, Math.max(heldRows.get(end) ?? 0, grew));
			}
		}
		const out: string[] = [];
		for (const [el, was] of marks) {
			if (!el.isConnected) continue;
			const r = el.getBoundingClientRect();
			const dx = Math.round((r.left - was.x) * 2) / 2;
			const dy = Math.round((r.top + window.scrollY - was.y) * 2) / 2;
			let by = was.y >= rowEnd - 0.5 ? pin.row : 0;
			for (const [end, grew] of heldRows) if (was.y >= end - 0.5) by += grew;
			by = Math.round(by * 2) / 2;
			if (dx !== 0 || dy !== by) {
				const cls = typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '';
				const as = by === 0 ? '' : ` (pinned 0,${by})`;
				out.push(`${el.tagName.toLowerCase()}.${cls} moved ${dx},${dy}${as}`);
			}
		}
		return out.slice(0, 8);
	}, pinned);
}

/** The top bar's search field's box. The trail beside it is the
 *  page's to change, by naming itself once its read lands; the field
 *  is not, and must not move when it does. */
function searchBox(page: Page) {
	return page.evaluate(() => {
		const half = (n: number) => Math.round(n * 2) / 2;
		const r = document.querySelector('.topbar-search')!.getBoundingClientRect();
		return { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) };
	});
}

/** The band's and the poster frame's boxes on a show's page. */
function frame(page: Page) {
	return page.evaluate(() => {
		const half = (n: number) => Math.round(n * 2) / 2;
		const box = (s: string) => {
			const r = document.querySelector(s)?.getBoundingClientRect();
			return r ? { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) } : null;
		};
		return { band: box('main .hero'), poster: box('main .masthead .poster-frame') };
	});
}

type Case = {
	title: string;
	launch: Launch;
	sizes: [number, number][];
	url: string;
	hold: RegExp[];
	/** Drawn while held. */
	waiting: string;
	/** Where marking starts: the waiting placeholder's top unless said. */
	from?: string;
	/** Drawn once let through. */
	landed: string;
	/** The show page's band and poster frame are compared too. */
	frame?: boolean;
	/** Drawn with no edge while held: a placeholder's fill alone. */
	edgeless?: string;
	/** What makes the case: once landed, `box` is taller than `than`
	 *  times `by`. */
	taller?: { box: string; than: string; by: number; says: string };
	/** What `landed` says once the page has all it waits for: Play
	 *  names its episode only after the count is in and where it goes
	 *  has been asked. */
	says?: RegExp;
	/** The placeholder fits the window and the landed page does not:
	 *  the scrollbar arrives with the page. */
	scrollArrives?: boolean;
	/** What makes a case with wider letters: once landed, this is drawn
	 *  wider by the stress. */
	widened?: string;
	/** A move the case is known to make at a window size, pinned as
	 *  measured (`moved`). Nothing moves unless said. */
	pinned?: (width: number) => Pinned;
};

const showDetail = /^\/api\/kitsu\/anime\/42$/;
const BUTTONS_WRAP = {
	box: '.actions',
	than: '.actions button.btn',
	by: 1.5,
	says: 'the buttons take two rows'
};
const CASES: Case[] = [
	{
		title: "a show's page, in Spanish at the smallest window",
		launch: { locale: 'es-419' },
		sizes: [[960, 600]],
		url: '/anime/42',
		hold: [showDetail],
		waiting: 'main .poster-skeleton',
		landed: 'main h1',
		frame: true,
		taller: {
			box: 'main .masthead-text',
			than: 'main .masthead .poster-frame',
			by: 1,
			says: "the masthead's words are taller than the poster"
		}
	},
	{
		title: "a show's page, at desktop sizes",
		launch: { locale: 'en' },
		sizes: [
			[1280, 800],
			[1920, 1080]
		],
		url: '/anime/42',
		hold: [showDetail],
		waiting: 'main .poster-skeleton',
		landed: 'main h1',
		frame: true,
		scrollArrives: true
	},
	...SWITCH_STATES.flatMap(({ on, label }): Case[] => [
		...(['es-419', 'pt-BR'] as const).map(
			(locale): Case => ({
				title: `a show's buttons, in ${locale} at the smallest window${label}`,
				launch: { locale, on },
				sizes: [[960, 600]],
				url: '/anime/42',
				hold: [/^\/api\/availability$/],
				waiting: '.actions-loading',
				landed: '.actions button.btn',
				taller: BUTTONS_WRAP,
				edgeless: '.actions-loading .action-skel'
			})
		),
		{
			title: `a show's buttons, with wider letters at the smallest window${label}`,
			launch: { locale: 'en', wider: true, on },
			sizes: [[960, 600]],
			url: '/anime/42',
			hold: [/^\/api\/availability$/],
			waiting: '.actions-loading',
			landed: '.actions button.btn',
			widened: '.actions button.btn'
		}
	]),
	// A show the history has watched to episode 8: Play names where it
	// goes once the catalogue's count is in, the next episode when it
	// plays (12 counted). With the switch off, a count of 7 caps it;
	// with the switch on, it holds the episode, and Play says so on a
	// second line. In each language, at the smallest window and the
	// largest, nothing under the row moves, with two moves pinned as
	// measured. Spanish and Portuguese at the smallest window wrap the
	// held words onto a third line, and the row grows by it. And the
	// held episodes' tiles say so on two lines (./episode-meta-fit), so
	// the tiles after them stand lower.
	...SWITCH_STATES.flatMap(({ on, label }) =>
		(['en', 'es-419', 'pt-BR', 'ru'] as const).flatMap((locale) =>
			([12, 7] as const).map(
				(count): Case => ({
					title: `a show's buttons, Play naming an episode, ${count} counted, in ${locale}${label}`,
					launch: { locale, on, watched: 8, count },
					sizes: [
						[960, 600],
						[1920, 1080]
					],
					url: '/anime/42',
					hold: [/^\/api\/availability$/],
					waiting: '.actions-loading',
					landed: on && count === 7 ? '.actions button.btn-held' : '.actions button.btn',
					says: /\d/,
					pinned:
						on && count === 7
							? (width) => ({
									row: width === 960 && (locale === 'es-419' || locale === 'pt-BR') ? 12 : 0,
									heldTiles: true
								})
							: undefined
				})
			)
		)
	),
	{
		title: "a show's episodes",
		launch: { locale: 'en' },
		sizes: [
			[960, 600],
			[1920, 1080]
		],
		url: '/anime/42',
		hold: [/^\/api\/kitsu\/episodes\/42$/],
		waiting: '.ep-tile-skel',
		from: '.body-col-episodes',
		landed: '.ep-grid .ep-tile:not(.ep-tile-skel)'
	},
	{
		title: "a show's episodes, opened at the second page",
		launch: { locale: 'en' },
		sizes: [[1920, 1080]],
		url: `/anime/${shortShow.id}?page=2`,
		hold: [/^\/api\/kitsu\/episodes\/43$/],
		waiting: '.ep-tile-skel',
		from: '.body-col-episodes',
		landed: '.ep-grid .ep-tile:not(.ep-tile-skel)'
	},
	{
		title: 'the player',
		launch: { locale: 'en' },
		sizes: [
			[960, 600],
			[1920, 1080]
		],
		url: '/play/42?episode=1',
		hold: [showDetail, /^\/api\/kitsu\/episodes\/42$/],
		waiting: '.ep-section .ep-list-empty',
		from: '.ep-section',
		landed: '.ep-section ol li'
	}
];

for (const c of CASES) {
	test(`what is on screen stays when the read lands: ${c.title}`, async () => {
		test.setTimeout(180_000);
		const held = new Held();
		const { app, page } = await launch(held, c.launch);
		try {
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			expect(await page.evaluate(() => document.documentElement.lang)).toBe(c.launch.locale);
			if (c.launch.wider) await widerLetters(page, true);
			for (const [width, height] of c.sizes) {
				await follow(page, '/about');
				await resize(app, page, width, height);
				held.hold(c.hold);
				await follow(page, c.url);
				await expect.poll(() => held.asked).toBeGreaterThan(0);
				await page.locator(c.waiting).first().waitFor();
				// Whatever else the page reads lands first.
				await page.waitForTimeout(500);
				await settled(page);
				const before = c.frame ? await frame(page) : null;
				const scrolls = () =>
					page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight);
				if (c.scrollArrives) {
					expect(await scrolls(), `the placeholder fits ${width}x${height}`).toBe(false);
				}
				if (c.edgeless) {
					const edges = await page.evaluate(
						(q: string) =>
							[...document.querySelectorAll(q)].map((e) => getComputedStyle(e).borderTopColor),
						c.edgeless
					);
					expect(edges.length).toBeGreaterThan(0);
					for (const edge of edges)
						expect(edge, 'the placeholder draws no edge').toBe('rgba(0, 0, 0, 0)');
				}
				expect(await mark(page, c.from ?? c.waiting)).toBeGreaterThan(0);
				const search = await searchBox(page);
				held.release();
				await page
					.locator(c.landed)
					.filter(c.says ? { hasText: c.says } : {})
					.first()
					.waitFor();
				await page.waitForTimeout(300);
				await settled(page);
				if (c.scrollArrives) {
					expect(await scrolls(), `the page outgrows ${width}x${height}`).toBe(true);
				}
				if (c.taller) {
					const t = c.taller;
					const [box, than] = await page.evaluate(
						(q: { box: string; than: string }) =>
							[q.box, q.than].map((s) => document.querySelector(s)!.getBoundingClientRect().height),
						t
					);
					expect(box, `${t.says} at ${width}x${height}, so the case is made`).toBeGreaterThan(
						than * t.by
					);
				}
				if (c.widened) {
					expect(
						await widened(page, c.widened),
						`${c.widened} is drawn wider at ${width}x${height}, so the case is made`
					).toBeCloseTo(WIDER_EM, 3);
				}
				expect(await moved(page, c.pinned?.(width)), `at ${width}x${height}`).toEqual([]);
				expect(await searchBox(page), `the search field at ${width}x${height}`).toEqual(search);
				if (before) expect(await frame(page), `at ${width}x${height}`).toEqual(before);
			}
		} finally {
			await stopApp(app);
		}
	});
}
