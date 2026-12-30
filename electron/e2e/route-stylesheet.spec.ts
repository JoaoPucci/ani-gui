/**
 * Every route is drawn with its own stylesheet applied, the first time
 * it opens, in the packaged app.
 *
 * Beyond the root layout's stylesheets, which the package's index.html
 * links, a route's rules come in stylesheets that the app asks for,
 * beside the route's code, the first time that route (or another that
 * shares them) opens. The router asks for a route's code twice on one
 * navigation: once ahead, not waited for, and once waited for. The
 * build's loader inserts the stylesheet's link on the first ask and
 * waits for it to load there; it used to answer the second ask at once
 * for a link it had already inserted, loaded or not. The route was
 * then drawn as soon as its code had arrived, and whenever the
 * stylesheet arrived later the viewer saw the page unstyled or mislaid
 * for a moment.
 *
 * Unaided, which file arrives first is a race the stylesheet usually
 * wins. Here the spec holds back, from the main process, every
 * stylesheet the window asks the package for, by HOLD_MS: the order a
 * slow or busy disk gives, so that a route drawn without waiting for
 * its stylesheets is drawn before them every time. The hold is set on
 * the running app's session from this spec (holdStylesheets); nothing
 * in the app has it. The stylesheets the package's index.html links
 * itself are never held: every document has them from its start, and
 * they hold its first paint back as any stylesheet in a document's head
 * does.
 *
 * At the frame each route's content is first drawn, the spec asks the
 * document whether any stylesheet it has been given is still loading,
 * and reads the route's outermost element's computed style; once every
 * stylesheet has loaded, it reads that style again (PROPERTIES says
 * which routes that comparison can tell anything about). It also
 * counts the stylesheets held back while each route opened, and
 * expects some for every route. The first page is opened on a fresh
 * document with the window's cache off, the others by a link press
 * inside the app, each for the first time in that document.
 *
 * The first page's first frame waits for the app's start, so it can be
 * drawn before a held stylesheet only while the hold outlasts that
 * start. HOLD_MS is two seconds for that. On a machine whose start
 * takes longer, the first page's case passes without having been put
 * to the test; the other routes' cases do not depend on it.
 *
 * A failure says what the launch was doing around it (Timeline): what
 * the main process held of the windows, the splash and the renderer's
 * words, read on its own timer from the launch on, what the open
 * document went through, and when the spec took each step. A CI run once
 * found the fresh document's first page never drawn, with the splash
 * still up, and nothing on record said why.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, emptyHistory, topRated, trending } from './fixtures/kitsu';
import {
	appWindow,
	launchPackagedApp,
	packagedBinary,
	ROUTER_READY_ATTRIBUTE,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** How long each stylesheet's answer is held back: far longer than a
 *  route's code takes to arrive from the package, and than the app's
 *  start before the first page's first frame. */
const HOLD_MS = 2000;

const show = { ...topRated[0], id: '42', canonical_title: 'Route Stylesheet Show' };

const json = (body: unknown) => ({
	status: 200,
	contentType: 'application/json',
	body: JSON.stringify(body)
});

/** The computed properties read from a route's outermost element: the
 *  ones a route's stylesheet sets for layout and type, which an
 *  unstyled element shows at their defaults. The show page's outermost
 *  element (its `main.page`) and the franchise placeholder's set none
 *  of them, so for those two the comparison has nothing to tell and
 *  the check of the stylesheets still loading carries them; the other
 *  routes' outermost elements set some. Only properties whose computed
 *  value is the one the stylesheet states: a width, an auto margin or
 *  a grid's tracks compute to what layout made of them, and change as
 *  the route's content arrives however it was styled. */
const PROPERTIES = [
	'display',
	'position',
	'box-sizing',
	'padding-block-start',
	'padding-inline-start',
	'margin-block-start',
	'max-inline-size',
	'font-family',
	'font-size',
	'flex-direction',
	'gap'
];

type FirstFrame = {
	path: string;
	/** The stylesheet links of the document with no sheet yet. */
	loading: string[];
	/** PROPERTIES of the route's outermost element, in that order. */
	style: string[];
};

/**
 * Installed on every document the window loads, before its scripts:
 * each time the route outlet (`main.content`) is given a new outermost
 * element, the frame that first draws it records what it was drawn
 * with on `window.__firstFrames`, and keeps the element on
 * `window.__routeRoots` to read again later.
 */
function watchFirstFrames(properties: string[]) {
	const w = window as unknown as {
		__firstFrames: FirstFrame[];
		__routeRoots: Element[];
	};
	w.__firstFrames = [];
	w.__routeRoots = [];
	let outlet: Element | null = null;
	let last: Element | null = null;
	const seen = () => {
		const root = outlet?.firstElementChild ?? null;
		if (!root || root === last) return;
		last = root;
		requestAnimationFrame(() => {
			const style = getComputedStyle(root);
			w.__routeRoots.push(root);
			w.__firstFrames.push({
				path: location.pathname,
				loading: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')]
					.filter((link) => !link.sheet)
					.map((link) => link.href),
				style: properties.map((p) => style.getPropertyValue(p))
			});
		});
	};
	new MutationObserver(() => {
		if (!outlet) {
			outlet = document.querySelector('main.content');
			if (!outlet) return;
			new MutationObserver(seen).observe(outlet, { childList: true });
		}
		seen();
	}).observe(document, { childList: true, subtree: true });
}

/**
 * Installed on every document the window loads, before its scripts:
 * when the document started (its time origin) and, from there, the
 * steps of its life the spec's waits depend on: its visibility, its
 * first animation frame (asked for, which a window given no frames
 * never answers), its parse and the router's start (`routerMark`, the
 * attribute launch.ts waits for). Read for a failure's report only.
 */
function watchDocument(routerMark: string) {
	const life = { origin: performance.timeOrigin, url: location.href, events: [] as [number, string][] };
	(window as unknown as { __documentLife: typeof life }).__documentLife = life;
	const note = (what: string) => life.events.push([Math.round(performance.now()), what]);
	note(`started, ${document.visibilityState}`);
	document.addEventListener('visibilitychange', () => note(`now ${document.visibilityState}`));
	document.addEventListener('DOMContentLoaded', () => note('parsed'));
	requestAnimationFrame(() => note('first animation frame'));
	// The script runs before the document has its root element: the
	// router's mark is watched for once it does.
	const router = new MutationObserver(() => {
		if (!document.documentElement?.hasAttribute(routerMark)) return;
		note('router listening');
		router.disconnect();
	});
	const watchRoot = () => router.observe(document.documentElement, { attributes: true, attributeFilter: [routerMark] });
	if (document.documentElement) {
		watchRoot();
	} else {
		const rooted = new MutationObserver(() => {
			if (!document.documentElement) return;
			rooted.disconnect();
			watchRoot();
		});
		rooted.observe(document, { childList: true });
	}
}

/** How often the main process reads its state for the report. */
const SAMPLE_MS = 100;

/**
 * Starts, in the main process, a record of what it holds of the
 * launch: the renderer's words and the wake (lib/app-window.cjs), the
 * splash's record (lib/splash.cjs), and each window still open, mapped
 * or not. Read every SAMPLE_MS on the main process's own timer, kept
 * when it changes, each with the time it was read; the record goes
 * with the app. The renderer's words and the wake are the launch's,
 * not a document's: they say a page mounted or rendered, not which of
 * the window's documents it was.
 *
 * Returns when the main process started, by its own clock.
 */
function recordLaunch(app: ElectronApplication): Promise<number> {
	return app.evaluate(({ BrowserWindow }, ms) => {
		const main = (process as unknown as { mainModule: NodeJS.Module }).mainModule;
		const appWindow = main.require('./lib/app-window.cjs');
		const splash = main.require('./lib/splash.cjs');
		const read = () =>
			JSON.stringify({
				ready: appWindow.lastAppReady(),
				wake: appWindow.lastWake(),
				splash: splash.lastSplashState(),
				windows: BrowserWindow.getAllWindows()
					.filter((w) => !w.isDestroyed())
					.map((w) => ({
						splash: (w as unknown as Record<string, unknown>).aniGuiSplash === true,
						visible: w.isVisible(),
						minimized: w.isMinimized(),
						focused: w.isFocused(),
						// Without its query, and a file's path without its
						// folders: the splash's carries its whole text.
						url: w.webContents
							.getURL()
							.split('?')[0]
							.replace(/^file:.*\//, 'file:'),
						loading: w.webContents.isLoading()
					}))
			});
		const record = { events: [] as [number, string][], last: '' };
		(globalThis as unknown as { __launchRecord: typeof record }).__launchRecord = record;
		const sample = () => {
			let now: string;
			try {
				now = read();
			} catch (e) {
				now = `unreadable: ${String(e)}`;
			}
			if (now !== record.last) record.events.push([Date.now(), now]);
			record.last = now;
		};
		sample();
		setInterval(sample, ms).unref();
		return Date.now() - process.uptime() * 1000;
	}, SAMPLE_MS);
}

/** The longest the report waits for the app or the window to answer
 *  one read: a failure's report must not hang on either. */
const REPORT_READ_MS = 2000;

function bounded<T>(read: Promise<T>): Promise<T | string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<string>((r) => {
		timer = setTimeout(() => r(`no answer within ${REPORT_READ_MS} ms`), REPORT_READ_MS);
	});
	return Promise.race([read.catch((e: unknown) => `unreadable: ${String(e).split('\n')[0]}`), late]).finally(() =>
		clearTimeout(timer)
	);
}

/**
 * What a launch went through, for a failure's report: the main
 * process's record (recordLaunch), the spec's own steps, and what the
 * open document recorded of itself (watchDocument), each at its time
 * since the main process started.
 */
class Timeline {
	private readonly marks: [number, string][] = [];

	private constructor(
		private readonly app: ElectronApplication,
		/** When the main process started, or when the record could not
		 *  be started, the moment it was asked to. */
		private readonly origin: number,
		private readonly started: string
	) {}

	static async start(app: ElectronApplication): Promise<Timeline> {
		const asked = Date.now();
		const origin = await bounded(recordLaunch(app));
		return typeof origin === 'number'
			? new Timeline(app, Math.round(origin), "ms since the app's main process started")
			: new Timeline(app, asked, `ms since the spec asked the app to record (its start time did not come back: ${origin})`);
	}

	mark(what: string) {
		this.marks.push([Date.now(), what]);
	}

	/** Every line so far, in time order, ending with what the open
	 *  document recorded of its route frames (watchFirstFrames). `page`
	 *  is the app's window, when the launch got as far as one. */
	async report(page: Page | null): Promise<string> {
		type Life = { origin: number; url: string; events: [number, string][] };
		const main = await bounded(
			this.app.evaluate(
				() => (globalThis as unknown as { __launchRecord?: { events: [number, string][] } }).__launchRecord?.events ?? []
			)
		);
		const life = page
			? await bounded(page.evaluate(() => (window as unknown as { __documentLife?: Life }).__documentLife ?? null))
			: null;
		const frames = page
			? await bounded(
					page.evaluate(() =>
						((window as unknown as { __firstFrames?: FirstFrame[] }).__firstFrames ?? []).map((f) => ({
							path: f.path,
							loading: f.loading.map((href) => href.replace(/^.*\//, ''))
						}))
					)
				)
			: 'no window';
		const lines: [number, string][] = this.marks.map(([t, what]) => [t, `spec: ${what}`]);
		if (typeof main !== 'string') for (const [t, now] of main) lines.push([t, `main: ${now}`]);
		if (life && typeof life === 'object') {
			for (const [t, what] of life.events) lines.push([Math.round(life.origin + t), `page ${life.url}: ${what}`]);
		}
		lines.sort((a, b) => a[0] - b[0]);
		return [
			`what the launch went through (${this.started}; the main process read every ${SAMPLE_MS} ms, logged on change):`,
			...(typeof main === 'string' ? [`main: its record: ${main}`] : []),
			...lines.map(([t, what]) => `${`+${t - this.origin} ms`.padStart(10)}  ${what}`),
			`the open document: ${typeof life === 'string' ? life : life ? life.url : 'no record of it'}`,
			`its route frames: ${typeof frames === 'string' ? frames : JSON.stringify(frames)}`
		].join('\n');
	}
}

/** The stylesheets the package's index.html links itself: they are in
 *  every document from its start and hold its first paint back until
 *  they load, as a browser does for any stylesheet in a document's
 *  head. No route asks for them. */
function documentStylesheets(): string[] {
	const index = path.join(path.dirname(packagedBinary), 'resources', 'frontend', 'build', 'index.html');
	const html = fs.readFileSync(index, 'utf8');
	return [...html.matchAll(/<link href="([^"]+\.css)" rel="stylesheet">/g)].map((m) => m[1]);
}

/** Holds back by `ms` every stylesheet the app's window asks the
 *  `app://` package for, except the document's own (`keep`), and counts
 *  them on the main process. The hold is the test's: it is set from
 *  here on the running app's session, and nothing in the app has it.
 *  Holding the document's own stylesheets too would hold the first
 *  page's first paint as long, and with it the frame this spec reads. */
async function holdStylesheets(app: ElectronApplication, ms: number, keep: string[]) {
	await app.evaluate(
		({ BrowserWindow }, { wait, kept }) => {
			const g = globalThis as unknown as { __heldStylesheets: string[] };
			g.__heldStylesheets = [];
			const sessions = new Set(BrowserWindow.getAllWindows().map((w) => w.webContents.session));
			for (const session of sessions) {
				session.webRequest.onBeforeRequest({ urls: ['app://localhost/*'] }, (details, callback) => {
					const { pathname } = new URL(details.url);
					if (!pathname.endsWith('.css') || kept.includes(pathname)) return callback({});
					g.__heldStylesheets.push(details.url);
					setTimeout(() => callback({}), wait);
				});
			}
		},
		{ wait: ms, kept: keep }
	);
}

function heldStylesheets(app: ElectronApplication): Promise<string[]> {
	return app.evaluate(() => (globalThis as unknown as { __heldStylesheets: string[] }).__heldStylesheets);
}

/** The franchise page's answer waits for the test to end: the page
 *  stays on the placeholder it draws first, so the element it was first
 *  drawn with is still there to read again. */
let releaseFranchise: () => void = () => {};
let franchiseHeld: Promise<void> = Promise.resolve();

async function launchOnce(onLaunch: (app: ElectronApplication) => void) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-route-stylesheet-'));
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
	onLaunch(app);
	const timeline = await Timeline.start(app);
	try {
		return await openWindow(app, timeline);
	} catch (e) {
		// A launch that fails says what it went through too, while the
		// app is still up to tell it (an app that exited took its record
		// with it). Attached rather than added to the error: the
		// cold-launch retry reads the error's text (lib/cold-launch.cjs).
		try {
			const body = await timeline.report(null);
			await test.info().attach('launch timeline', { body, contentType: 'text/plain' });
		} catch {
			// Nothing to add.
		}
		throw e;
	}
}

async function openWindow(app: ElectronApplication, timeline: Timeline) {
	const page = await appWindow(app);
	timeline.mark('appWindow returned: the first document has its router listening');
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		if (p === '/api/app-info') return answer(r, json(appInfo));
		if (p === '/api/settings') return answer(r, json(defaultSettings));
		if (p === '/api/history') return answer(r, json(emptyHistory));
		if (p === '/api/history/card-lines') return answer(r, json({}));
		if (p === '/api/kitsu/trending-anilist') return answer(r, json(trending));
		if (p === '/api/kitsu/top-rated') return answer(r, json(topRated));
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p.startsWith('/api/kitsu/anime/')) return answer(r, json(show));
		if (p.startsWith('/api/kitsu/episodes/')) return answer(r, json([]));
		if (p === '/api/kitsu/search') return answer(r, json([]));
		if (p === `/api/watch-order/${show.id}/franchise`) {
			await franchiseHeld;
			return answer(r, { status: 503 });
		}
		if (p === '/api/update-check') return answer(r, { status: 204 });
		// The rest goes to the test run's backend, which reaches nothing
		// beyond this machine (launch.ts): the pages draw what they draw
		// with its answers, and only their styles are read.
		return r.fallback();
	});
	await page.waitForURL((u) => u.protocol !== 'about:');
	timeline.mark(`the window shows ${page.url()}`);
	return { app, page, timeline };
}

async function launch() {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce((app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending as ElectronApplication | null;
				pending = null;
				if (dead) await stopDeadApp(dead);
			}
		}
	);
}

function firstFrames(page: Page): Promise<FirstFrame[]> {
	return page.evaluate(() => (window as unknown as { __firstFrames: FirstFrame[] }).__firstFrames);
}

/** PROPERTIES of the outermost element the route drawn `index`-th in
 *  this document was first drawn with, read now. */
function styleNow(page: Page, index: number, properties: string[]): Promise<string[] | null> {
	return page.evaluate(
		({ i, props }) => {
			const root = (window as unknown as { __routeRoots: Element[] }).__routeRoots[i];
			if (!root?.isConnected) return null;
			const style = getComputedStyle(root);
			return props.map((p) => style.getPropertyValue(p));
		},
		{ i: index, props: properties }
	);
}

/** Follows `href` as a press on a link inside the app does. */
async function follow(page: Page, href: string) {
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
}

/** How a route was first drawn: the stylesheets still loading at its
 *  first frame, file names only, and the properties of its outermost
 *  element that differed then from what they are once settled. */
type Drawn = { loading: string[]; unstyled: string[] };

/**
 * Waits for the route at `path` to be drawn, the first outermost
 * element drawn in this document from the `from`-th on with that path,
 * and for every stylesheet held back to have been answered; then says
 * how it was first drawn.
 */
async function drawnAs(page: Page, from: number, path: string): Promise<Drawn> {
	const drawn = async () => {
		const frames = await firstFrames(page);
		const i = frames.findIndex((f, n) => n >= from && f.path === path);
		return i < 0 ? null : i;
	};
	await expect.poll(drawn, { message: `${path} is drawn`, timeout: 15_000 }).not.toBeNull();
	const index = (await drawn())!;
	// Every stylesheet the document was given has loaded, and a frame
	// has been drawn since.
	await page.waitForFunction(() =>
		[...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].every((l) => l.sheet)
	);
	await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
	const first = (await firstFrames(page))[index];
	const now = await styleNow(page, index, PROPERTIES);
	if (!now) throw new Error(`${path}: the outermost element it was first drawn with is gone`);
	return {
		loading: first.loading.map((href) => href.replace(/^.*\//, '')),
		unstyled: PROPERTIES.filter((_, i) => first.style[i] !== now[i])
	};
}

/** The routes opened from inside the app, each for the first time. */
const ROUTES = [
	'/search',
	'/about',
	'/settings',
	'/diagnostics',
	'/account',
	`/anime/${show.id}`,
	`/anime/${show.id}/franchise`,
	`/play/${show.id}`
];

/** The open launch, for its failure's report. A failure inside the
 *  body is reported from its catch, before the app is stopped. So is a
 *  test that runs out of time inside an expect, which Playwright ends a
 *  little before the test's own deadline. A test that runs out of time
 *  anywhere else is reported from afterEach, which runs while the app
 *  is still up. Whichever comes first reports. */
let running: { page: Page; timeline: Timeline; reported: boolean } | null = null;

test.afterEach(async ({}, testInfo) => {
	const open = running;
	running = null;
	if (!open || open.reported || testInfo.status === testInfo.expectedStatus) return;
	open.reported = true;
	const report = await open.timeline.report(open.page);
	await testInfo.attach('timeline', { body: report, contentType: 'text/plain' });
	console.log(`${testInfo.title}: ${testInfo.status}\n${report}`);
});

test('the first page and each route are drawn with their stylesheet applied, the first time each opens', async () => {
	test.setTimeout(120_000);
	const info = test.info();
	franchiseHeld = new Promise((resolve) => (releaseFranchise = resolve));
	const { app, page, timeline } = await launch();
	const run = { page, timeline, reported: false };
	running = run;
	try {
		await checkRoutes(app, page, timeline);
	} catch (e) {
		if (!run.reported) {
			run.reported = true;
			// The report must never replace the failure it explains.
			try {
				const report = await timeline.report(page);
				await info.attach('timeline', { body: report, contentType: 'text/plain' });
				if (e instanceof Error) e.message += `\n\n${report}`;
			} catch {
				// Nothing to add.
			}
		}
		throw e;
	} finally {
		releaseFranchise();
		await stopApp(app);
	}
});

async function checkRoutes(app: ElectronApplication, page: Page, timeline: Timeline) {
	const own = documentStylesheets();
	expect(own.length, "the package's index.html links stylesheets of its own").toBeGreaterThan(0);
	await holdStylesheets(app, HOLD_MS, own);
	await page.addInitScript(watchDocument, ROUTER_READY_ATTRIBUTE);
	await page.addInitScript(watchFirstFrames, PROPERTIES);
	timeline.mark('stylesheets held, documents watched');
	// A fresh document: nothing of any route is in it yet, and the
	// first page opens with the stylesheets held back. The window's
	// first document has already loaded the first page's
	// stylesheets, and the renderer would hand the fresh document
	// its copies without asking the package again, so the cache is
	// off for this window: every stylesheet is asked for.
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Network.enable');
	await cdp.send('Network.setCacheDisabled', { cacheDisabled: true });
	const home = page.url();
	timeline.mark('cache off; swapping to about:blank');
	await page.goto('about:blank');
	timeline.mark('about:blank loaded');
	// How many stylesheets were held back while each route opened.
	const held: Record<string, number> = {};
	const first = (await heldStylesheets(app)).length;
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	timeline.mark(`${home} parsed in a fresh document, its router listening; waiting for / to be drawn`);
	const seen: Record<string, Drawn> = { '/': await drawnAs(page, 0, '/') };
	timeline.mark('/ drawn');
	held['/'] = (await heldStylesheets(app)).length - first;

	for (const href of ROUTES) {
		const from = (await firstFrames(page)).length;
		const before = (await heldStylesheets(app)).length;
		timeline.mark(`following ${href}`);
		await follow(page, href);
		seen[href] = await drawnAs(page, from, href);
		timeline.mark(`${href} drawn`);
		held[href] = (await heldStylesheets(app)).length - before;
	}
	// The hold was in place for every route: a stylesheet was held
	// back while each opened, so no route's check passed for want of
	// a stylesheet to wait for. (Each route's own stylesheet is asked
	// for beside its code, and nothing else asks for one now.)
	expect(
		Object.keys(held).filter((r) => held[r] === 0),
		'routes that opened without a stylesheet held back'
	).toEqual([]);
	const styled: Drawn = { loading: [], unstyled: [] };
	expect(seen).toEqual(Object.fromEntries(['/', ...ROUTES].map((r) => [r, styled])));
}
