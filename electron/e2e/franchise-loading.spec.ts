/**
 * The franchise page while its answer is being read.
 *
 * The page's answer walks the franchise on Kitsu, which can take
 * seconds, and until it landed the page drew nothing. It now draws a
 * placeholder of its own frame ($lib/watch-order/FranchiseSkeleton).
 * Layout and timing are the subject, so this runs in the packaged
 * app's Chromium, with the page's answer held back by the spec:
 *
 *   - The placeholder arrives once the read has lasted a beat (400 ms)
 *     and not before. Every frame painted from the navigation on is
 *     sampled, and no frame inside the beat shows it.
 *   - An answer that lands inside the beat never shows it at all: the
 *     page is drawn with no placeholder painted on any frame.
 *   - Opened from a show's page, whose answer named the franchise,
 *     its band, its poster, each line of its heading and its first row
 *     stand where the page's then stand, to the pixel, at the smallest
 *     window the app opens and at a common desktop size: the frame the
 *     page lands in is the one that was waiting. Here the name and the
 *     note each fit one line, and every line is compared;
 *     `franchise-placeholder-wrap.spec.ts` runs the cases where they
 *     wrap, and the one where nothing has named the franchise yet.
 *   - Its band is the band a show's page draws while the show loads
 *     ($lib/hero/HeroBand), behind the rail and the topbar as the
 *     page's is, and none of its heading's lines stands over it, as
 *     none of the page's words does.
 *   - Its fills pulse, and under reduced motion they hold still while
 *     the placeholder still arrives after the same beat.
 *   - The beat holds when the page's own stylesheet applies after the
 *     placeholder is drawn (see `holdNewStylesheets`).
 *
 * Every API request is stubbed; nothing leaves the machine.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, topRated } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { answer } from './stubs';

/** The beat the placeholder waits before it arrives. */
const BEAT_MS = 400;

const SIZES: [number, number][] = [
	[960, 600],
	[1280, 800]
];

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A case's answer the backend recorded (tests/fixtures/watch-order/scenarios). */
function scenarioAnswer(file: string, name: string): Record<string, unknown> {
	const scenario = JSON.parse(
		fs.readFileSync(
			path.resolve(__dirname, '../../tests/fixtures/watch-order/scenarios', `${file}.json`),
			'utf8'
		)
	) as { cases: { name: string; answer: Record<string, unknown> }[] };
	const found = scenario.cases.find((c) => c.name.includes(name));
	if (!found) throw new Error(`no case "${name}" in ${file}.json`);
	return found.answer;
}

/** The franchise page's answer. */
function franchiseAnswer(): unknown {
	return scenarioAnswer(
		'franchise-page',
		'shows the name the franchise read gives and counts what it lists'
	);
}

/** The show page's answer: a link to the franchise, named as its page
 *  is, read in the order the page's answer is (below). */
function showAnswer(): unknown {
	const a = scenarioAnswer(
		'detail-watch-order-strip',
		'links to the franchise page from a show that is its main story alone'
	) as { link: { stack: Record<string, unknown> } };
	return { ...a, order: 'released', link: { ...a.link, stack: { ...a.link.stack, name: 'Saga' } } };
}

const show = { ...topRated[0], id: '42', canonical_title: 'Saga: Second Arc' };

/** The franchise route's answer, held until the spec lets it through. */
class Held {
	private open: () => void = () => {};
	private gate: Promise<void> = Promise.resolve();
	asked = 0;
	hold() {
		this.gate = new Promise((r) => (this.open = r));
	}
	release() {
		this.open();
	}
	wait() {
		return this.gate;
	}
}

async function launchOnce(held: Held, onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-franchise-loading-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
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
	// The note for the order "as released", the shorter of the two.
	// The other is the longer, and took two lines at 960 wide in DejaVu
	// Sans, which a machine with few fonts drew the page in before the
	// app shipped its faces.
	const body = { ...(franchiseAnswer() as object), order: 'released' };
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (b: unknown) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(b)
			});
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === `/api/watch-order/${show.id}/show`) return j(showAnswer());
		if (p === `/api/kitsu/franchise/${show.id}/first-hop`) return j({ signal: 'link' });
		if (p === `/api/watch-order/${show.id}/franchise`) {
			held.asked += 1;
			await held.wait();
			return j(body);
		}
		if (p.startsWith('/api/kitsu/anime/')) return j(show);
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/update-check') return answer(r, { status: 204 });
		return j(null);
	});
	const home = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	// The app is up, so a press on a link is followed inside it.
	await page.locator('main.content').waitFor();
	return { app, page };
}

async function launch(held: Held) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(held, (app) => {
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

/**
 * Resizes the page's own window, and waits until the page has seen the
 * size and kept it. The app maximizes its window as it shows it, and
 * that can land after a first resize has taken: a size seen once is
 * then lost again, and what follows would be measured in a maximized
 * window under the smaller one's name. So the request is repeated
 * until five looks in a row, 200 ms apart, find the size.
 */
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

/** What the sampler below leaves on the window. */
type Sampled = {
	__frames: { at: number; shown: number | null; drawn: boolean }[];
	__sampling: boolean;
};

/**
 * Follows `href` as a link press would, sampling every frame painted
 * from that moment: how long since the press, how opaque the
 * placeholder is (null when there is none), and whether the page
 * itself is drawn.
 */
async function followSampling(page: Page, href: string) {
	await page.evaluate((h) => {
		const w = window as unknown as Sampled;
		w.__frames = [];
		w.__sampling = true;
		const began = performance.now();
		const tick = () => {
			if (!w.__sampling) return;
			const skeleton = document.querySelector('.franchise[aria-busy="true"]');
			w.__frames.push({
				at: performance.now() - began,
				shown: skeleton ? Number(getComputedStyle(skeleton).opacity) : null,
				drawn: document.querySelector('.franchise:not([aria-busy]) h1') !== null
			});
			requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
		const a = document.createElement('a');
		a.href = h;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
}

async function frames(page: Page) {
	const seen = await page.evaluate(() => {
		const w = window as unknown as Sampled;
		w.__sampling = false;
		return w.__frames ?? null;
	});
	// A press the app's router did not handle loads the page afresh,
	// and the samples go with the document they were kept on.
	if (!seen) throw new Error('the page was loaded afresh: the press was not followed in the app');
	return seen;
}

/**
 * Keeps the rules of every stylesheet the document is given from here
 * on from applying for `ms`, and counts them on the window.
 *
 * The beat must not depend on when the page's own stylesheet applies.
 * A route is drawn only once its stylesheets have loaded
 * (route-stylesheet.spec.ts), and it was not always so: the build's
 * loader once answered the router's second ask for a route's code
 * before the stylesheet the first ask inserted had loaded, and on
 * about one first opening of the franchise page in ten the last of the
 * document's stylesheet links had no sheet yet when the placeholder
 * was inserted. A sheet held back here is a stylesheet applying late,
 * made to happen every time: the link loads, so the route is drawn,
 * and its rules apply only later.
 */
async function holdNewStylesheets(page: Page, ms: number) {
	await page.evaluate((wait) => {
		const w = window as unknown as { __heldSheets: number };
		w.__heldSheets = 0;
		new MutationObserver((records) => {
			for (const record of records) {
				for (const node of record.addedNodes) {
					if (!(node instanceof HTMLLinkElement) || node.rel !== 'stylesheet') continue;
					const media = node.media;
					node.media = 'not all';
					w.__heldSheets += 1;
					setTimeout(() => (node.media = media), wait);
				}
			}
		}).observe(document.head, { childList: true });
	}, ms);
}

const skeleton = (page: Page) => page.locator('.franchise[aria-busy="true"]');

/** The masthead's lines as the placeholder draws them: the eyebrow, the
 *  name, the button and the note, each where its words begin. */
const LINES = [
	'.masthead-text .eyebrow-key',
	'.masthead-text .title .words',
	'.masthead-text .btn',
	'.masthead-text .order-note > .words:first-child'
].join(', ');

/** Opens the show's page and waits for its link to the franchise: its
 *  answer has then named the franchise and the order it was read in. */
async function openShowPage(page: Page) {
	await page.evaluate((to) => {
		const a = document.createElement('a');
		a.href = to;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, `/anime/${show.id}`);
	await page.locator(`main a[href="/anime/${show.id}/franchise"]`).first().waitFor();
}
const drawnPage = (page: Page) => page.locator('.franchise:not([aria-busy])');

/** The frame inside `root`: the boxes of the band and the poster,
 *  where the masthead's text begins and each of its lines stands, the
 *  rows' heading, the list and its first row, and the window they are
 *  in. */
function boxes(page: Page, root: string) {
	return page.evaluate((sel) => {
		const box = (el: Element | null) => {
			if (!el) return null;
			const r = el.getBoundingClientRect();
			const round = (n: number) => Math.round(n * 2) / 2;
			return {
				x: round(r.x),
				y: round(r.y),
				w: round(r.width),
				h: round(r.height)
			};
		};
		const frame = document.querySelector(sel);
		const at = (s: string) => box(frame?.querySelector(s) ?? null);
		/** Where a line stands and how tall it is: its width is its text's. */
		const line = (s: string) => {
			const b = at(s);
			return b && { y: b.y, h: b.h };
		};
		return {
			band: at('.hero'),
			poster: at('.poster-frame'),
			text: at('.masthead-text')?.x ?? null,
			eyebrow: line('.masthead .eyebrow'),
			title: line('.masthead .title'),
			button: line('.masthead .btn'),
			note: line('.masthead .order-note'),
			heading: line('.main-story .section-eyebrow'),
			story: at('.story-list') && { x: at('.story-list')!.x, y: at('.story-list')!.y },
			row: line('.story-row'),
			view: [window.innerWidth, window.innerHeight]
		};
	}, root);
}

for (const motion of ['no-preference', 'reduce'] as const) {
	test(`the placeholder arrives after a beat and stands where the page then stands (motion: ${motion})`, async () => {
		test.setTimeout(180_000);
		const held = new Held();
		const { app, page } = await launch(held);
		try {
			await page.emulateMedia({ reducedMotion: motion });
			for (const [width, height] of SIZES) {
				await resize(app, page, width, height);
				await openShowPage(page);
				await page.evaluate(() => window.scrollTo(0, 0));
				held.hold();
				const before = held.asked;
				await followSampling(page, `/anime/${show.id}/franchise`);
				await expect.poll(() => held.asked).toBe(before + 1);

				// It arrives, with the answer still out, and the beat it
				// waited is the beat's length: not sooner, and not later.
				await expect
					.poll(() => skeleton(page).evaluate((el) => Number(getComputedStyle(el).opacity)))
					.toBe(1);
				expect(await skeleton(page).evaluate((el) => getComputedStyle(el).transitionDelay)).toBe(
					`${BEAT_MS / 1000}s`
				);
				await expect(page.locator('main h1')).toHaveCount(0);
				// Its band is the hero band's own placeholder, the one a
				// show's page draws while the show loads.
				expect
					.soft(
						await skeleton(page).locator('.hero-frame .hero[aria-busy="true"]').count(),
						"the placeholder's band is the hero band's own placeholder"
					)
					.toBe(1);
				const pulse = await skeleton(page).evaluate((el) =>
					['.hero > *', '.poster-frame'].map((s) => {
						const fill = el.querySelector(s);
						return fill ? getComputedStyle(fill).animationName : null;
					})
				);
				for (const name of pulse) {
					if (motion === 'reduce') expect(name).toBe('none');
					else expect(name).not.toBe('none');
				}
				const waiting = await boxes(page, '.franchise[aria-busy="true"]');

				// Its bars read as lines of one block: each starts where the
				// text will. And none stands over the band, as none of the
				// page's words does: the band's fill is the bars' own
				// colour, and a bar over it would not show.
				const drawn = await skeleton(page).evaluate((el, lines) => {
					const half = (n: number) => Math.round(n * 2) / 2;
					const boxes = (s: string) =>
						[...el.querySelectorAll(s)].map((b) => b.getBoundingClientRect());
					const left = (s: string) => boxes(s).map((b) => half(b.x));
					return {
						text: left('.masthead-text')[0],
						lines: left(lines),
						tops: boxes(lines).map((b) => half(b.y)),
						foot: half(boxes('.hero')[0].bottom),
						list: left('.story-list')[0],
						heading: left('.main-story .section-eyebrow .bar')[0]
					};
				}, LINES);
				expect(drawn.lines).toEqual([drawn.text, drawn.text, drawn.text, drawn.text]);
				expect(drawn.heading).toBe(drawn.list);
				expect
					.soft(
						drawn.tops.filter((top) => top < drawn.foot),
						`no line of the heading stands over the band, whose foot is at ${drawn.foot}`
					)
					.toEqual([]);

				// The answer lands: the page, where the placeholder stood.
				held.release();
				await expect(drawnPage(page).locator('h1')).toHaveText('Saga');
				await expect(skeleton(page)).toHaveCount(0);
				await expect
					.poll(() =>
						drawnPage(page).evaluate((el) =>
							el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished')
						)
					)
					.toBe(true);
				const landed = await boxes(page, '.franchise:not([aria-busy])');
				for (const [part, measured] of Object.entries(landed)) {
					expect(measured, `the page has its ${part}`).not.toBeNull();
				}
				expect(waiting.view, 'the window is the size the case names').toEqual([width, height]);
				// The placeholder sets the heading's own words: each of its
				// lines is as tall as the page's. Said first and by name, so
				// a line that wrapped differently reads as that.
				for (const part of ['eyebrow', 'title', 'note'] as const) {
					expect(
						landed[part]!.h,
						`the page's ${part} is as tall as the placeholder's at ${width}x${height}`
					).toBe(waiting[part]!.h);
				}
				expect(waiting, `at ${width}x${height}`).toEqual(landed);

				// No frame inside the beat showed it.
				const seen = await frames(page);
				const early = seen.filter((f) => f.at < BEAT_MS);
				expect(early.length).toBeGreaterThan(0);
				expect(early.filter((f) => (f.shown ?? 0) > 0)).toEqual([]);
				expect(seen.some((f) => f.shown === 1)).toBe(true);

				// Back to the show's page, where the press was made, for the
				// next size.
				await page.goBack();
				await expect(drawnPage(page)).toHaveCount(0);
			}
		} finally {
			await stopApp(app);
		}
	});
}

test('an answer that lands inside the beat never shows the placeholder', async () => {
	test.setTimeout(120_000);
	const held = new Held();
	const { app, page } = await launch(held);
	try {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		await resize(app, page, 1280, 800);
		// The answer is let through as soon as the placeholder is in the
		// page, so the wait measured is the answer's alone: the route's
		// own first load is behind it.
		held.hold();
		await followSampling(page, `/anime/${show.id}/franchise`);
		await skeleton(page).waitFor({ state: 'attached' });
		held.release();
		await expect(drawnPage(page).locator('h1')).toHaveText('Saga');

		const seen = await frames(page);
		const waited = seen.filter((f) => f.shown !== null);
		const landed = seen.find((f) => f.drawn);
		// The placeholder was in the page, on frames that were painted,
		// and the page replaced it inside the beat. A machine that took
		// longer than the beat to draw a stubbed answer has not run the
		// case, and says so here.
		expect(waited.length, 'frames painted with the placeholder in the page').toBeGreaterThan(0);
		expect(landed, 'the page was drawn').toBeDefined();
		expect(landed!.at - waited[0].at, 'the answer landed inside the beat').toBeLessThan(BEAT_MS);
		expect(waited.filter((f) => f.shown !== 0)).toEqual([]);
	} finally {
		await stopApp(app);
	}
});

for (const motion of ['no-preference', 'reduce'] as const) {
	test(`the beat holds when the page's stylesheet applies after the placeholder is drawn (motion: ${motion})`, async () => {
		test.setTimeout(120_000);
		const held = new Held();
		const { app, page } = await launch(held);
		try {
			await page.emulateMedia({ reducedMotion: motion });
			await resize(app, page, 1280, 800);
			// The app's first opening of the page: its stylesheet is not in
			// the document yet, and its rules apply 150 ms after its link
			// is inserted.
			await holdNewStylesheets(page, 150);
			held.hold();
			await followSampling(page, `/anime/${show.id}/franchise`);
			await expect.poll(() => held.asked).toBe(1);
			await expect
				.poll(() => skeleton(page).evaluate((el) => Number(getComputedStyle(el).opacity)))
				.toBe(1);
			held.release();
			await expect(drawnPage(page).locator('h1')).toHaveText('Saga');

			const seen = await frames(page);
			const sheets = await page.evaluate(
				() => (window as unknown as { __heldSheets: number }).__heldSheets
			);
			expect(sheets, 'a stylesheet was held back').toBeGreaterThan(0);
			const early = seen.filter((f) => f.at < BEAT_MS);
			expect(early.some((f) => f.shown === 0)).toBe(true);
			expect(early.filter((f) => (f.shown ?? 0) > 0)).toEqual([]);
		} finally {
			await stopApp(app);
		}
	});
}
