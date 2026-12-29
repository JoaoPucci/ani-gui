/**
 * A page that draws a placeholder while it reads lands without moving
 * what is already on screen.
 *
 * The cases are the places that moved when this spec was written, each
 * in the conditions that moved it (a survey of the app's placeholders
 * at three window sizes, in English, Spanish, Portuguese and Russian
 * and with DejaVu as the machine's only fonts; the survey itself is
 * not part of this spec, which runs only the cases below):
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
 *     Portuguese at the smallest window, and English in DejaVu Sans).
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
 * buttons wrapped, the masthead's words outgrew the poster, the page
 * is drawn in DejaVu, the scrollbar arrived with the page), so a run
 * in which nothing wrapped fails by name instead of passing without
 * having tested anything. The episodes and the player moved under no
 * condition but the read itself.
 *
 * Each case holds the read, waits for every other read of the API the
 * page makes to be over and the page to be still, marks where everything on the page stands
 * from the placeholder's top down, lets the read through, waits for
 * the page to come to rest again and asserts that nothing still on
 * the page moved, naming what did and by how much, then that the
 * search field kept its box. A placeholder is
 * replaced, not moved: what it drew is not
 * compared, except the band and the poster's frame on a show's page,
 * which stand in for the page's own and are compared by place.
 *
 * Every API request is stubbed; nothing leaves the machine.
 */
import { type ElectronApplication, type Page, type Request } from '@playwright/test';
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
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { answer } from './stubs';

const DEJAVU = '/usr/share/fonts/truetype/dejavu';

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
	/** The requests waiting at the gate. */
	waiting = new Set<Request>();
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

/** The page's reads of the API that are not over yet, seen two ways.
 *
 * In the page: every `fetch` it starts to the API is noted as it is
 * started and struck off when its promise settles. A look made in the
 * page is ordered with the page's own calls, so a read started before
 * the look is either in it or already answered; and the stubs below
 * answer a request only once the browser has reported it here, so an
 * answered one is in the browser's view until its body has arrived.
 *
 * In the browser: every request to the API (a picture or an event
 * stream too, which are not a `fetch`) from the browser's report of it
 * until its body has arrived or it failed. A request the page has made
 * but the browser has not reported yet is not among these. The view
 * starts with the document under test: a request of the app's first
 * document is not in it. */
class Reads {
	private open = new Set<Request>();
	/** The browser's reports of requests to the API so far. */
	reported = 0;
	constructor(private page: Page) {
		page.on('request', (r) => {
			if (!new URL(r.url()).pathname.startsWith('/api/')) return;
			this.open.add(r);
			this.reported += 1;
		});
		const done = (r: Request) => this.open.delete(r);
		page.on('requestfinished', done);
		page.on('requestfailed', done);
	}
	/** Notes the page's fetches; before the document under test. */
	static watch(page: Page) {
		return page.addInitScript(() => {
			const native = window.fetch;
			const out = new Map<number, string>();
			let started = 0;
			(window as unknown as { __apiReads: () => unknown }).__apiReads = () => ({
				started,
				out: [...out.values()]
			});
			window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
				let path: string | null = null;
				try {
					path = new URL(input instanceof Request ? input.url : String(input), location.href)
						.pathname;
				} catch {
					// Not a URL this page can read: not one of its API reads.
				}
				const reply = native.call(window, input, init);
				if (path === null || !path.startsWith('/api/')) return reply;
				const id = ++started;
				out.set(id, path);
				// The app's own promise is the one it would have had: one it
				// neither awaits nor catches still rejects unhandled.
				return reply.then(
					(r) => {
						out.delete(id);
						return r;
					},
					(e) => {
						out.delete(id);
						throw e;
					}
				);
			} as typeof fetch;
		});
	}
	/** The reads not over yet but those `held` holds, by path, and how
	 *  many reads there have been so far, started in the page and
	 *  reported by the browser. */
	async pending(held: Held) {
		const page = await this.page.evaluate(() =>
			(window as unknown as { __apiReads: () => { started: number; out: string[] } }).__apiReads()
		);
		const browser = [...this.open]
			.filter((r) => !held.waiting.has(r))
			.map((r) => new URL(r.url()).pathname);
		const out = [...new Set([...page.out.filter((p) => !held.holds(p)), ...browser])].sort();
		return { reads: page.started + this.reported, out };
	}
}

type Launch = { locale: string; dejavu: boolean };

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
	if (l.dejavu) {
		const conf = path.join(tmp, 'fonts.conf');
		fs.writeFileSync(
			conf,
			[
				'<?xml version="1.0"?>',
				'<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
				'<fontconfig>',
				`<dir>${DEJAVU}</dir>`,
				`<cachedir>${path.join(tmp, 'fontconfig')}</cachedir>`,
				'<alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>',
				'<alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>',
				'<alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>',
				'</fontconfig>',
				''
			].join('\n')
		);
		env.FONTCONFIG_FILE = conf;
	}
	const app = await launchPackagedApp(env, { profile: tmp });
	onLaunch(app);
	const page = await appWindow(app);
	await Reads.watch(page);
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (b: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(b) });
		if (held.holds(p)) {
			held.asked += 1;
			held.waiting.add(r.request());
			try {
				await held.wait();
			} finally {
				held.waiting.delete(r.request());
			}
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
			return j({ available: true, episode_count: short ? 14 : 12, extra_episodes: [] });
		}
		if (p === '/api/kitsu/search') return j(similar);
		if (p === `/api/kitsu/franchise/${show.id}/first-hop`) return j({ signal: 'none' });
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/update-check') return answer(r, { status: 204 });
		if (p.startsWith('/api/play/stream')) return answer(r, { status: 503 });
		return j(null);
	});
	const home = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	const reads = new Reads(page);
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	await page.locator('main.content').waitFor();
	return { app, page, reads };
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

/** Whether every family the page names is drawn in DejaVu: each named
 *  family of the body's stack sets text exactly as DejaVu Sans does,
 *  and each of the display's as DejaVu Serif. */
function drawnInDejavu(page: Page) {
	return page.evaluate(() => {
		const c = document.createElement('canvas').getContext('2d')!;
		const width = (family: string) => {
			c.font = `16px ${family}`;
			return c.measureText('What is on screen stays where it stood').width;
		};
		const named = (stack: string) =>
			stack
				.split(',')
				.map((f) => f.trim())
				.filter((f) => /^['"]/.test(f));
		const css = getComputedStyle(document.documentElement);
		const sans = width('"DejaVu Sans"');
		const serif = width('"DejaVu Serif"');
		return (
			named(css.getPropertyValue('--font-body')).every((f) => width(`${f}, sans-serif`) === sans) &&
			named(css.getPropertyValue('--font-display')).every((f) => width(`${f}, serif`) === serif)
		);
	});
}

/** Waits until nothing with an end is still animating. */
async function settled(page: Page, timeout?: number, message?: string) {
	await expect
		.poll(
			() =>
				page.evaluate(() =>
					document
						.getAnimations()
						.every(
							(a) =>
								a.playState !== 'running' ||
								!Number.isFinite(Number(a.effect?.getComputedTiming().endTime))
						)
				),
			{ timeout, message }
		)
		.toBe(true);
}

/** Waits until the page is at rest: every read of the API it started
 *  is over (answered, body and all, or failed), but those the case
 *  holds; two frames have passed since; nothing with an end is
 *  animating; and the page made no read meanwhile. Each sign is waited
 *  on, not a time: under load, a page takes as long as it takes. What
 *  this cannot see is a read the page starts after the last look, from
 *  a timer or a later frame, nor a picture or an event stream whose
 *  request the browser has not reported by then (see Reads). */
async function atRest(page: Page, reads: Reads, held: Held, what: string) {
	const deadline = Date.now() + 15_000;
	const left = () => deadline - Date.now();
	let last = await reads.pending(held);
	for (;;) {
		if (left() <= 0) {
			throw new Error(
				`${what}: the page kept reading for 15 s; out at the last look: ${JSON.stringify(last.out)}`
			);
		}
		await expect
			.poll(async () => (last = await reads.pending(held)).out, {
				message: `${what}: the reads still out`,
				timeout: left()
			})
			.toEqual([]);
		const before = last.reads;
		// The page lays out and paints what the answers brought.
		const framed = await page.evaluate(
			(ms) =>
				new Promise<boolean>((r) => {
					setTimeout(() => r(false), ms);
					requestAnimationFrame(() => requestAnimationFrame(() => r(true)));
				}),
			Math.max(1_000, left())
		);
		if (!framed) throw new Error(`${what}: the page drew no frames`);
		await settled(page, Math.max(1, left()), `${what}: something is still animating`);
		last = await reads.pending(held);
		if (last.reads === before && last.out.length === 0) return;
	}
}

/** Notes where every box that paints something stands, from the top
 *  of `from`'s first match down. */
function mark(page: Page, from: string) {
	return page.evaluate((sel) => {
		const top = document.querySelector(sel)!.getBoundingClientRect().top + window.scrollY;
		const marks = new Map<Element, { x: number; y: number }>();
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
			marks.set(el, { x: r.left, y: r.top + window.scrollY });
		}
		(window as unknown as { __marks: typeof marks }).__marks = marks;
		return marks.size;
	}, from);
}

/** What moved since `mark`, among the boxes still on the page. */
function moved(page: Page) {
	return page.evaluate(() => {
		const marks = (window as unknown as { __marks: Map<Element, { x: number; y: number }> })
			.__marks;
		const out: string[] = [];
		for (const [el, was] of marks) {
			if (!el.isConnected) continue;
			const r = el.getBoundingClientRect();
			const dx = Math.round((r.left - was.x) * 2) / 2;
			const dy = Math.round((r.top + window.scrollY - was.y) * 2) / 2;
			if (dx !== 0 || dy !== 0) {
				const cls = typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '';
				out.push(`${el.tagName.toLowerCase()}.${cls} moved ${dx},${dy}`);
			}
		}
		return out.slice(0, 8);
	});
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
	/** The placeholder fits the window and the landed page does not:
	 *  the scrollbar arrives with the page. */
	scrollArrives?: boolean;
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
		launch: { locale: 'es-419', dejavu: false },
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
		launch: { locale: 'en', dejavu: false },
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
	...(['es-419', 'pt-BR'] as const).map(
		(locale): Case => ({
			title: `a show's buttons, in ${locale} at the smallest window`,
			launch: { locale, dejavu: false },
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
		title: "a show's buttons, in DejaVu Sans at the smallest window",
		launch: { locale: 'en', dejavu: true },
		sizes: [[960, 600]],
		url: '/anime/42',
		hold: [/^\/api\/availability$/],
		waiting: '.actions-loading',
		landed: '.actions button.btn'
	},
	{
		title: "a show's episodes",
		launch: { locale: 'en', dejavu: false },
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
		launch: { locale: 'en', dejavu: false },
		sizes: [[1920, 1080]],
		url: `/anime/${shortShow.id}?page=2`,
		hold: [/^\/api\/kitsu\/episodes\/43$/],
		waiting: '.ep-tile-skel',
		from: '.body-col-episodes',
		landed: '.ep-grid .ep-tile:not(.ep-tile-skel)'
	},
	{
		title: 'the player',
		launch: { locale: 'en', dejavu: false },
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
		if (c.launch.dejavu) {
			expect(existsSync(DEJAVU), `the DejaVu fonts are at ${DEJAVU}`).toBe(true);
		}
		const held = new Held();
		const { app, page, reads } = await launch(held, c.launch);
		try {
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			expect(await page.evaluate(() => document.documentElement.lang)).toBe(c.launch.locale);
			if (c.launch.dejavu) {
				expect(await drawnInDejavu(page), 'the page is drawn in DejaVu').toBe(true);
			}
			for (const [width, height] of c.sizes) {
				await follow(page, '/about');
				await resize(app, page, width, height);
				held.hold(c.hold);
				await follow(page, c.url);
				await expect.poll(() => held.asked).toBeGreaterThan(0);
				await page.locator(c.waiting).first().waitFor();
				// Every other read of the API the page makes is over first.
				await atRest(page, reads, held, 'the page beside the held read');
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
				await page.locator(c.landed).first().waitFor();
				await atRest(page, reads, held, 'the page once the read lands');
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
				expect(await moved(page), `at ${width}x${height}`).toEqual([]);
				expect(await searchBox(page), `the search field at ${width}x${height}`).toEqual(search);
				if (before) expect(await frame(page), `at ${width}x${height}`).toEqual(before);
			}
		} finally {
			await stopApp(app);
		}
	});
}
