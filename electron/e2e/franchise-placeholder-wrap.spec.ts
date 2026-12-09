/**
 * The franchise page lands where its placeholder waited, however its
 * words wrap.
 *
 * While the page's answer is read it draws a placeholder of itself
 * ($lib/watch-order/FranchiseSkeleton), and the rows under its
 * masthead stand where the masthead's words end. The franchise's
 * name and the line under it about the watch order are the two that
 * wrap: a long name, a narrow window, a wide font (DejaVu Sans, what
 * a machine with few fonts draws the page in) and a longer language
 * each take one of them onto a second line. A placeholder holding one
 * line for each then had the rows, and the masthead's lower lines,
 * move down by that line when the page landed.
 *
 * Opened from a show's page, the show's answer has named the
 * franchise and the order already, so the placeholder sets the very
 * words the page will, and wraps where the page wraps. This opens the
 * franchise page from a show page as a viewer does, holds the page's
 * answer, measures where the placeholder put each line of its
 * masthead and its rows, lets the answer through and asserts the page
 * put every one of them in the same place, in each case that wraps:
 *
 *   - a name that takes more than one line, at the smallest window
 *     the app opens and at two desktop sizes;
 *   - the order note ("linked", the default and the longer of the two)
 *     in Portuguese and in Russian, at the smallest window;
 *   - the long name again when the machine's only fonts are DejaVu
 *     (a fontconfig of that alone), wider than most, at the smallest
 *     window and a desktop size;
 *   - a title being watched, whose caption the page sets beside its
 *     button and the placeholder cannot know of, at the smallest
 *     window and a desktop size.
 *
 * In every case the top bar's search field keeps its box too. Opened
 * from a show's page, the trail beside it says "Anime" while the page
 * is read and names the show once it lands, and the field gave the
 * longer trail room by narrowing. Opened from Home (below), it says
 * "Anime" while the page is read and, once it lands, the show the
 * franchise's answer says the page was opened from, in that place.
 *
 * Each case about a wrap first says that the line it is about did
 * wrap there, so a run that wrapped nothing fails by name instead of
 * passing without having tested anything.
 *
 * Opened with nothing that names the franchise yet (here, from Home,
 * before any show page), the placeholder draws only what no word
 * moves, the band and the poster's frame, and the page lands around
 * them.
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

/** A name that takes more than one line at every size measured, in
 *  any face the machine might draw it in: two lines at 1920 wide even
 *  in a Times-metric serif (Liberation Serif, the narrowest of those
 *  measured, sets it 1.3 times the title's width there), two or more at
 *  960 (three in the wider faces). The franchise's name alone, "That Time I Got Reincarnated
 *  as a Slime", fit one line at 1920 in such a face. */
const LONG_NAME = 'That Time I Got Reincarnated as a Slime: Visions of Coleus';
const DEJAVU = '/usr/share/fonts/truetype/dejavu';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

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

const show = { ...topRated[0], id: '42', canonical_title: 'Saga: Second Arc' };

/** The show page's answer: a franchise link alone, its stack naming
 *  the franchise as the franchise page will. */
function showAnswer(name: string): unknown {
	const a = scenarioAnswer(
		'detail-watch-order-strip',
		'links to the franchise page from a show that is its main story alone'
	) as { link: { stack: Record<string, unknown> } };
	return { ...a, link: { ...a.link, stack: { ...a.link.stack, name } } };
}

/** The franchise page's answer, under `name`, in the order "linked";
 *  with `resuming`, a title being watched under that name, which the
 *  page captions beside its button. */
function franchiseAnswer(name: string, resuming?: string): unknown {
	if (resuming) {
		const a = scenarioAnswer(
			'franchise-page',
			'resumes the title being watched, and says where'
		) as {
			page: { resume: { entry: Record<string, unknown> } };
		};
		const resume = { ...a.page.resume, entry: { ...a.page.resume.entry, title: resuming } };
		return { ...a, order: 'linked', page: { ...a.page, name, resume } };
	}
	const a = scenarioAnswer(
		'franchise-page',
		'shows the name the franchise read gives and counts what it lists'
	) as { page: Record<string, unknown> };
	return { ...a, order: 'linked', page: { ...a.page, name } };
}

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

type Launch = { locale: string; dejavu: boolean; name: string; resuming?: string };

async function launchOnce(held: Held, l: Launch, onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-franchise-wrap-${process.pid}-${Date.now()}`);
	fs.mkdirSync(path.join(tmp, 'config', 'ani-gui'), { recursive: true });
	// The language the app runs in is config.toml's.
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
		// A machine whose only fonts are DejaVu: every family the page
		// asks for falls back to DejaVu Sans, Serif or Sans Mono.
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
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (b: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(b) });
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, locale: l.locale });
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === `/api/watch-order/${show.id}/show`) return j(showAnswer(l.name));
		if (p === `/api/watch-order/${show.id}/franchise`) {
			held.asked += 1;
			await held.wait();
			return j(franchiseAnswer(l.name, l.resuming));
		}
		if (p === `/api/kitsu/franchise/${show.id}/first-hop`) return j({ signal: 'link' });
		if (p.startsWith('/api/kitsu/anime/')) return j(show);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 12, extra_episodes: [] });
		}
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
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
	await expect.poll(() => new URL(page.url()).pathname).toBe(href);
}

const skeleton = (page: Page) => page.locator('.franchise[aria-busy="true"]');
const drawnPage = (page: Page) => page.locator('.franchise:not([aria-busy])');

/** Where each part of the frame inside `root` stands: the band, the
 *  poster, the masthead's text column and each of its lines, the rows'
 *  heading, the list and its first row. A part the root does not draw
 *  is null. */
function parts(page: Page, root: string) {
	return page.evaluate((sel) => {
		const half = (n: number) => Math.round(n * 2) / 2;
		const frame = document.querySelector(sel);
		const box = (s: string) => {
			const el = frame?.querySelector(s);
			if (!el) return null;
			const r = el.getBoundingClientRect();
			return { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) };
		};
		/** A line's place and height: its width is its words'. */
		const line = (s: string) => {
			const b = box(s);
			return b && { x: b.x, y: b.y, h: b.h };
		};
		return {
			band: box('.hero'),
			poster: box('.poster-frame'),
			text: box('.masthead-text') && { x: box('.masthead-text')!.x },
			eyebrow: line('.masthead .eyebrow'),
			title: line('.masthead .title'),
			button: line('.masthead .btn'),
			note: line('.masthead .order-note'),
			heading: line('.main-story .section-eyebrow'),
			// Its place: the page lists its own number of rows.
			list: box('.story-list') && { x: box('.story-list')!.x, y: box('.story-list')!.y },
			row: line('.story-row'),
			// The top bar's search field, which the trail beside it, named
			// once the page lands, must not move.
			search: (() => {
				const r = document.querySelector('.topbar-search')!.getBoundingClientRect();
				return { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) };
			})()
		};
	}, root);
}

/** One line of `selector`'s own font, in px, inside the landed page. */
function lineHeight(page: Page, selector: string) {
	return drawnPage(page)
		.locator(selector)
		.first()
		.evaluate((el) => {
			const probe = document.createElement('span');
			probe.textContent = 'x';
			el.appendChild(probe);
			const h = probe.getBoundingClientRect().height;
			probe.remove();
			const lh = parseFloat(getComputedStyle(el).lineHeight);
			return Number.isFinite(lh) ? lh : h;
		});
}

/** Whether every family the page names is drawn in DejaVu: each named
 *  family of the body's stack sets text exactly as DejaVu Sans does,
 *  and each of the display's as DejaVu Serif, so none of them is on the
 *  machine but DejaVu's own. */
function drawnInDejavu(page: Page) {
	return page.evaluate(() => {
		const c = document.createElement('canvas').getContext('2d')!;
		const width = (family: string) => {
			c.font = `16px ${family}`;
			return c.measureText('The franchise page lands where it waited').width;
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

/** Opens the show page, then its franchise link with the franchise's
 *  answer held; returns what the placeholder drew and what the page
 *  then drew. */
async function openFromShowPage(page: Page, held: Held) {
	await follow(page, `/anime/${show.id}`);
	const link = page.locator(`main a[href="/anime/${show.id}/franchise"]`).first();
	await link.waitFor();
	held.hold();
	const asked = held.asked;
	await link.click();
	await expect.poll(() => held.asked).toBe(asked + 1);
	await expect
		.poll(() => skeleton(page).evaluate((el) => Number(getComputedStyle(el).opacity)))
		.toBe(1);
	const waiting = await parts(page, '.franchise[aria-busy="true"]');
	held.release();
	await expect(skeleton(page)).toHaveCount(0);
	await expect(drawnPage(page).locator('h1')).toBeVisible();
	await expect
		.poll(() =>
			drawnPage(page).evaluate((el) =>
				el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished')
			)
		)
		.toBe(true);
	const landed = await parts(page, '.franchise:not([aria-busy])');
	return { waiting, landed };
}

type Case = {
	title: string;
	launch: Launch;
	sizes: [number, number][];
	/** The line that wraps at every size, which the case is about. */
	wraps: 'title' | 'note' | null;
};

const CASES: Case[] = [
	{
		title: 'a name that takes more than one line',
		launch: { locale: 'en', dejavu: false, name: LONG_NAME },
		sizes: [
			[960, 600],
			[1280, 800],
			[1920, 1080]
		],
		wraps: 'title'
	},
	{
		title: 'the order note in Portuguese',
		launch: { locale: 'pt-BR', dejavu: false, name: 'Saga' },
		sizes: [[960, 600]],
		wraps: 'note'
	},
	{
		title: 'the order note in Russian',
		launch: { locale: 'ru', dejavu: false, name: 'Saga' },
		sizes: [[960, 600]],
		wraps: 'note'
	},
	{
		title: 'a name that takes more than one line in DejaVu',
		launch: { locale: 'en', dejavu: true, name: LONG_NAME },
		sizes: [
			[960, 600],
			[1280, 800]
		],
		wraps: 'title'
	},
	{
		// The placeholder cannot know whether a title is being watched:
		// its button row is the button alone. The page's caption beside
		// the button must not take the row onto a second line.
		title: 'a title being watched, captioned beside the button',
		launch: {
			locale: 'en',
			dejavu: false,
			name: 'Saga',
			resuming: 'Saga: The Final Arc of the Long Journey Home, Part Two'
		},
		sizes: [
			[960, 600],
			[1280, 800]
		],
		wraps: null
	}
];

for (const c of CASES) {
	test(`opened from a show page, the page lands where its placeholder waited: ${c.title}`, async () => {
		test.setTimeout(180_000);
		if (c.launch.dejavu) {
			expect(existsSync(DEJAVU), `the DejaVu fonts are at ${DEJAVU}`).toBe(true);
		}
		const held = new Held();
		const { app, page } = await launch(held, c.launch);
		try {
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			expect(await page.evaluate(() => document.documentElement.lang)).toBe(c.launch.locale);
			if (c.launch.dejavu)
				expect(await drawnInDejavu(page), 'the page is drawn in DejaVu').toBe(true);
			for (const [width, height] of c.sizes) {
				await resize(app, page, width, height);
				await page.evaluate(() => window.scrollTo(0, 0));
				const { waiting, landed } = await openFromShowPage(page, held);
				for (const [part, measured] of Object.entries(landed)) {
					expect(measured, `the page has its ${part}`).not.toBeNull();
				}
				if (c.wraps) {
					const selector = c.wraps === 'title' ? '.masthead .title' : '.masthead .order-note';
					const one = await lineHeight(page, selector);
					expect(
						landed[c.wraps]!.h,
						`the page's ${c.wraps} takes more than one line at ${width}x${height}, so the case wraps`
					).toBeGreaterThan(one * 1.5);
				}
				expect(waiting, `at ${width}x${height}`).toEqual(landed);
				await page.goBack();
				await expect(drawnPage(page)).toHaveCount(0);
			}
		} finally {
			await stopApp(app);
		}
	});
}

test('opened with nothing naming the franchise yet, the placeholder draws no word and the page lands around it', async () => {
	test.setTimeout(120_000);
	const held = new Held();
	const { app, page } = await launch(held, { locale: 'en', dejavu: false, name: LONG_NAME });
	try {
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		for (const [width, height] of [
			[960, 600],
			[1920, 1080]
		] as [number, number][]) {
			await resize(app, page, width, height);
			await page.evaluate(() => window.scrollTo(0, 0));
			held.hold();
			const asked = held.asked;
			// From Home: no show page has answered for this franchise.
			await follow(page, `/anime/${show.id}/franchise`);
			await expect.poll(() => held.asked).toBe(asked + 1);
			await expect
				.poll(() => skeleton(page).evaluate((el) => Number(getComputedStyle(el).opacity)))
				.toBe(1);
			const waiting = await parts(page, '.franchise[aria-busy="true"]');
			// The band and the poster's frame, which no word moves, and nothing else.
			expect(waiting.band).not.toBeNull();
			expect(waiting.poster).not.toBeNull();
			for (const part of [
				'eyebrow',
				'title',
				'button',
				'note',
				'heading',
				'list',
				'row'
			] as const) {
				expect(waiting[part], `the placeholder draws no ${part}`).toBeNull();
			}
			held.release();
			await expect(drawnPage(page).locator('h1')).toHaveText(LONG_NAME);
			await expect
				.poll(() =>
					drawnPage(page).evaluate((el) =>
						el.getAnimations({ subtree: true }).every((a) => a.playState === 'finished')
					)
				)
				.toBe(true);
			const landed = await parts(page, '.franchise:not([aria-busy])');
			expect(
				{ band: landed.band, poster: landed.poster, search: landed.search },
				`at ${width}x${height}`
			).toEqual({
				band: waiting.band,
				poster: waiting.poster,
				search: waiting.search
			});
			await page.goBack();
			await expect(drawnPage(page)).toHaveCount(0);
		}
	} finally {
		await stopApp(app);
	}
});

test("the placeholder's words stay undrawn in a forced-colours theme and cannot be selected", async () => {
	test.setTimeout(120_000);
	const held = new Held();
	const { app, page } = await launch(held, { locale: 'en', dejavu: false, name: LONG_NAME });
	try {
		await page.emulateMedia({ reducedMotion: 'no-preference', forcedColors: 'active' });
		await resize(app, page, 1280, 800);
		await follow(page, `/anime/${show.id}`);
		const link = page.locator(`main a[href="/anime/${show.id}/franchise"]`).first();
		await link.waitFor();
		held.hold();
		const asked = held.asked;
		await link.click();
		await expect.poll(() => held.asked).toBe(asked + 1);
		await expect
			.poll(() => skeleton(page).evaluate((el) => Number(getComputedStyle(el).opacity)))
			.toBe(1);
		// A theme that forces colours repaints text and its underline in
		// its own colour, and a selection paints text in the selection's:
		// either would print what the placeholder only holds room for.
		// There each run draws its outline alone, as a show page's
		// placeholder does, and no fill.
		const words = await skeleton(page).evaluate((el) => {
			const runs = [...el.querySelectorAll('.masthead-text [aria-hidden="true"] *')].filter((e) =>
				[...e.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== '')
			);
			return {
				runs: runs.length,
				drawn: runs
					.map((e) => getComputedStyle(e).color)
					.filter((c) => !/^rgba\(.*,\s*0\)$/.test(c) && c !== 'transparent'),
				selectable: runs.map((e) => getComputedStyle(e).userSelect).filter((u) => u !== 'none'),
				filled: runs.map((e) => getComputedStyle(e).backgroundImage).filter((b) => b !== 'none'),
				underlined: [...el.querySelectorAll('.masthead-text .text-link')]
					.map((e) => getComputedStyle(e).textDecorationLine)
					.filter((d) => d !== 'none')
			};
		});
		expect(words.runs, "the placeholder holds the masthead's words").toBeGreaterThan(0);
		expect(words.drawn, 'no run of words is drawn').toEqual([]);
		expect(words.selectable, 'no run of words can be selected').toEqual([]);
		expect(words.filled, 'no run of words draws a fill').toEqual([]);
		expect(words.underlined, 'no link draws its underline').toEqual([]);
		held.release();
		await expect(drawnPage(page).locator('h1')).toHaveText(LONG_NAME);
	} finally {
		await stopApp(app);
	}
});
