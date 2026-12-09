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
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, emptyHistory, topRated, trending } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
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
	const page = await appWindow(app);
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
	return { app, page };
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

test('the first page and each route are drawn with their stylesheet applied, the first time each opens', async () => {
	test.setTimeout(120_000);
	franchiseHeld = new Promise((resolve) => (releaseFranchise = resolve));
	const { app, page } = await launch();
	try {
		const own = documentStylesheets();
		expect(own.length, "the package's index.html links stylesheets of its own").toBeGreaterThan(0);
		await holdStylesheets(app, HOLD_MS, own);
		await page.addInitScript(watchFirstFrames, PROPERTIES);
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
		await page.goto('about:blank');
		// How many stylesheets were held back while each route opened.
		const held: Record<string, number> = {};
		const first = (await heldStylesheets(app)).length;
		await page.goto(home, { waitUntil: 'domcontentloaded' });
		const seen: Record<string, Drawn> = { '/': await drawnAs(page, 0, '/') };
		held['/'] = (await heldStylesheets(app)).length - first;

		for (const href of ROUTES) {
			const from = (await firstFrames(page)).length;
			const before = (await heldStylesheets(app)).length;
			await follow(page, href);
			seen[href] = await drawnAs(page, from, href);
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
	} finally {
		releaseFranchise();
		await stopApp(app);
	}
});
