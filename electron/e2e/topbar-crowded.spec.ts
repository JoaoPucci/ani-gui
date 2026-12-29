/**
 * The top bar leaves the show's title its room in the most crowded row
 * it can hold, at every window, in every language and in a wide face.
 *
 * The row holds the trail (Home · the show · the episode), the search
 * pill, and, when there are any, an update badge, the download dock and
 * a signed-in account's chip, then the window's buttons. Each of those
 * took room from the show's title, which at the smallest window was
 * left a letter or two, or nothing at all. The title is owed six rem of
 * the row, about twelve letters, whatever its length; the walk holds it
 * to at least six rem, or all of itself. A label that is not a show's
 * title (a page's own name: Search, Settings) is owed all of itself: it
 * was owed six rem, and Settings read "Configura…" in Portuguese and
 * Spanish beside a search pill still showing its key hint.
 * When the row runs short of that, the rest of it gives way in a set
 * order ($lib/topbar/fold): the gaps between the items narrow, the
 * search's key hint goes, the account's chip shows its picture alone,
 * and last the trail moves to a row of its own under the rest. The
 * search pill's width follows the window and those steps, never the
 * trail's text: it is as wide idle, focused or holding a query, and
 * never narrower than its placeholder's words.
 *
 * The worst row, built the way a reader gets it, not drawn by hand:
 *   - signed in to MyAnimeList under a name of sixteen characters, the
 *     longest the site allows (the keyring's answer, through the main
 *     process's own handler);
 *   - an update waiting (the update check's answer);
 *   - a download running, started from the show's page through its
 *     dialog, its speed reported at ten characters (1,023 KB/s), as
 *     long as the dock's longest reading, for which it keeps its room;
 *   - on the player, at episode 1024, and at episode 148 in Russian,
 *     whose labels are the longest;
 *   - in each language the app ships (read from the frontend's inlang
 *     project), in the machine's face and with DejaVu as the machine's
 *     only fonts, wider than most;
 *   - and at each window walked, the pill idle, focused, and left
 *     holding a query, in the face as drawn and then with every label
 *     in the row set wider, as a face wider still would draw it.
 *
 * In every one of those readings:
 *   - the show's title shows at least six rem, or all of itself where
 *     it is shorter, and a page's own name all of itself; no other
 *     label is cut; every label is on one line,
 *     and the title carries its whole text as a tooltip exactly while it
 *     is cut;
 *   - the search field shows its placeholder whole, and the pill is as
 *     wide focused and holding a query as idle;
 *   - no two items of the bar overlap, every item is inside the window,
 *     and neither the bar nor the page scrolls sideways;
 *   - on two rows the trail is the second, the bar is taller by the
 *     height the page is laid out for (`--topbar-row-two`) and no more,
 *     and the trail is still first in the bar as Tab walks it;
 *   - the account's name, while the chip shows less than all of it, is
 *     the chip's tooltip.
 * The walk sees both shapes: one row at the largest window, two at the
 * smallest, on the player.
 *
 * Then, in the launches at episode 1024, the other pages with a
 * trail (a show's page opened from a search, its franchise page,
 * Search, Settings, the account page and Home), at the smallest
 * window, at 1152 and at 1280 wide, with the same row, and how many
 * rows each takes there; the pages that name themselves alone
 * (Search, Settings, the account page) at every window between too.
 *
 * And a page landing moves no item of the bar. While a show's page or
 * a franchise page reads its show, the trail holds the title's place
 * with a word; when the title arrives, the bar's items stand where they
 * stood, the pill above all: it was sized by the trail before, and
 * narrowed by the title's length as the title arrived. At a window
 * where the trail keeps to the bar's row (1280) and at one where it has
 * its own (the smallest).
 *
 * And, in the same launches, a page reached without the window
 * changing folds as the window folds it: the player and the franchise
 * page reached from a show opened from a search, whose trail names the
 * search on the way, and Search reached from the franchise page, which
 * folds further at 1152 wide. Each is read as it arrives and again
 * after the window changes by a pixel and back, at the smallest
 * window, at 1152 and at 1280 wide.
 *
 * Every API request is stubbed, but for the player's play and stream,
 * which run on the backend's replay of a seeded row (see real-play.ts).
 */
import { type CDPSession, type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { continueKitsuEpisode6, continueKitsuMatch } from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';
import { answer } from './stubs';

const FRONTEND = path.join(__dirname, '..', '..', 'frontend');

/** The locales the app ships: the frontend's inlang project lists them. */
const LOCALES = (
	JSON.parse(fs.readFileSync(path.join(FRONTEND, 'project.inlang', 'settings.json'), 'utf8')) as {
		locales: string[];
	}
).locales;

/** A message of the frontend's, in `locale`, its `{name}`s filled. */
function message(
	locale: string,
	namespace: string,
	key: string,
	fill: Record<string, string> = {}
): string {
	const file = path.join(FRONTEND, 'messages', locale, `${namespace}.json`);
	const text = (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)[key];
	if (typeof text !== 'string') throw new Error(`${locale}/${namespace}.json has no ${key}`);
	return text.replace(/\{(\w+)\}/g, (_, name: string) => fill[name] ?? `{${name}}`);
}

const DEJAVU = '/usr/share/fonts/truetype/dejavu';

/** How much of the row the show's title keeps, in rem, where it is
 *  longer than that (TITLE_MIN_REM in $lib/topbar/fold). */
const TITLE_MIN_REM = 6;

/** What the second row adds to the bar (`--topbar-row-two`), in rem. */
const ROW_TWO_REM = 2.4;

/** The longest name MyAnimeList allows: sixteen characters. */
const USERNAME = 'longest_username';

/** The fastest a download reports in KB/s: 1,023 KB/s, ten
 *  characters, as many as "123.4 MB/s". */
const WIDEST_RATE = 1023.4 * 1024;

const TITLE = "Frieren: Beyond Journey's End";
const QUERY = "frieren beyond journey's end season two";

const SMALLEST = [960, 600] as const;
const LARGEST = [1920, 1080] as const;
const WINDOWS = [
	SMALLEST,
	[1024, 640],
	[1060, 744],
	[1152, 720],
	[1216, 760],
	[1280, 800],
	[1366, 768],
	[1440, 900],
	[1600, 900],
	LARGEST
] as const;

const show = {
	...continueKitsuMatch,
	canonical_title: TITLE,
	english_title: TITLE,
	titles: { en_jp: TITLE },
	status: 'current',
	episode_count: 1100
};

function franchiseAnswer(): unknown {
	const file = path.resolve(
		__dirname,
		'../../tests/fixtures/watch-order/scenarios/franchise-page-banner.json'
	);
	const suite = JSON.parse(fs.readFileSync(file, 'utf8')) as {
		cases: { name: string; answer: { page: Record<string, unknown> } }[];
	};
	const found = suite.cases.find((c) => c.name.includes('fills the height with AniList'));
	if (!found) throw new Error('franchise-page-banner.json has no AniList banner case');
	return { ...found.answer, page: { ...found.answer.page, opened_from: { id: show.id, title: TITLE } } };
}

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
	// The four the app ships today; a list read wrong must not pass as a
	// short walk.
	expect(LOCALES.length).toBeGreaterThanOrEqual(4);
});

/** Serves the caption fixtures: the stream the player plays. */
async function mediaServer(): Promise<{ origin: string; close: () => void }> {
	const dir = path.join(__dirname, 'fixtures', 'captions');
	const types: Record<string, string> = {
		'.m3u8': 'application/vnd.apple.mpegurl',
		'.ts': 'video/mp2t'
	};
	const server = http.createServer((req, res) => {
		const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname);
		const file = path.join(dir, name);
		if (!existsSync(file)) {
			res.writeHead(404).end();
			return;
		}
		const body = fs.readFileSync(file);
		res.writeHead(200, {
			'content-type': types[path.extname(name)] ?? 'application/octet-stream',
			'content-length': body.length
		});
		res.end(body);
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** A read the spec holds until it lets it through. */
class Held {
	private gate: Promise<void> | null = null;
	private open: (() => void) | null = null;
	asked = 0;
	hold() {
		this.gate = new Promise<void>((r) => (this.open = r));
	}
	release() {
		this.open?.();
		this.gate = null;
		this.open = null;
	}
	async wait() {
		this.asked += 1;
		await this.gate;
	}
}

/** One DevTools session per page, kept open: an override lasts only as
 *  long as the session that set it. */
const sessions = new WeakMap<Page, CDPSession>();

async function sizeViewport(page: Page, width: number, height: number) {
	let cdp = sessions.get(page);
	if (!cdp) {
		cdp = await page.context().newCDPSession(page);
		sessions.set(page, cdp);
	}
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		width,
		height,
		deviceScaleFactor: 0,
		mobile: false
	});
	await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
	await settle(page);
}

/** Two frames, so what was just changed is laid out. */
function settle(page: Page) {
	return page.evaluate(
		() =>
			new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
	);
}

/** Sets every label in the bar wider, or back: space between letters,
 *  six hundredths of an em more, as a face wider than the machine's
 *  would draw them, added to each label's own spacing in a constructed
 *  sheet (the window's policy refuses inline style). The bar is read
 *  again on the next change of the window's size, as a face that
 *  arrives late is read when it lands. */
async function widerLetters(page: Page, wider: boolean) {
	await page.evaluate((wider) => {
		const doc = document as Document & { topbarWider?: CSSStyleSheet };
		const sheets = document.adoptedStyleSheets.filter((s) => s !== doc.topbarWider);
		if (wider) {
			doc.topbarWider ??= new CSSStyleSheet();
			doc.topbarWider.replaceSync(
				[
					'.crumbs ol { letter-spacing: calc(var(--tracking-meta) + 0.06em) !important; }',
					'.topbar-search input, .topbar-search-sizer { letter-spacing: 0.06em !important; }',
					'.account-chip-name, .dl-speed { letter-spacing: 0.06em !important; }'
				].join('\n')
			);
			sheets.push(doc.topbarWider);
		}
		document.adoptedStyleSheets = sheets;
	}, wider);
}

/** Replaces the page's EventSource so that a download's stream is one
 *  the spec plays, and any other (a play's) is the real one. */
async function playDownloadStreams(page: Page) {
	await page.evaluate(() => {
		type Listener = (ev: MessageEvent) => void;
		const Real = window.EventSource;
		class PlayedSource {
			readonly url: string;
			readyState = 1;
			private listeners = new Map<string, Listener[]>();
			constructor(url: string) {
				this.url = url;
			}
			addEventListener(type: string, fn: Listener) {
				this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
			}
			removeEventListener() {}
			close() {
				this.readyState = 2;
			}
			emit(type: string, data: unknown) {
				const ev = new MessageEvent(type, { data: JSON.stringify(data) });
				for (const fn of this.listeners.get(type) ?? []) fn(ev);
			}
		}
		const w = window as unknown as { __dlStreams: PlayedSource[]; EventSource: unknown };
		w.__dlStreams = [];
		w.EventSource = function (url: string, init?: EventSourceInit) {
			if (new URL(url, location.href).pathname === '/api/download/stream') {
				const source = new PlayedSource(url);
				w.__dlStreams.push(source);
				return source;
			}
			return new Real(url, init);
		};
	});
}

/** Client-side navigation, as a link the app draws makes it. */
async function follow(page: Page, href: string) {
	await page.evaluate((h) => {
		const a = document.createElement('a');
		a.href = h;
		document.body.append(a);
		a.click();
		a.remove();
	}, href);
	await page.waitForURL((u) => u.pathname + u.search === href, { timeout: 20_000 });
}

type Launch = { locale: string; dejavu: boolean; episode: number };

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
	width: number;
	height: number;
}

/** The bar, measured in one frame. */
function readBar(page: Page) {
	return page.evaluate(() => {
		const box = (el: Element): Box => {
			const r = el.getBoundingClientRect();
			return {
				left: r.left,
				right: r.right,
				top: r.top,
				bottom: r.bottom,
				width: r.width,
				height: r.height
			};
		};
		type Box = {
			left: number;
			right: number;
			top: number;
			bottom: number;
			width: number;
			height: number;
		};
		const bar = document.querySelector<HTMLElement>('header.topbar');
		const crumbs = bar?.querySelector('.crumbs');
		const search = bar?.querySelector('.topbar-search');
		const input = search?.querySelector('input');
		if (!bar || !search || !input) return null;
		const labels = [...(crumbs?.querySelectorAll('ol > li:not(.sep)') ?? [])].map((li) => {
			const label = li.querySelector<HTMLElement>('a, span') ?? (li as HTMLElement);
			const style = getComputedStyle(label);
			return {
				text: (label.textContent ?? '').trim(),
				yields: li.classList.contains('yields'),
				titleSlot: li.classList.contains('title-slot'),
				shown: label.getBoundingClientRect().width,
				whole: label.scrollWidth,
				cut: label.scrollWidth > label.clientWidth,
				ellipsis:
					style.textOverflow === 'ellipsis' &&
					style.whiteSpace === 'nowrap' &&
					style.overflowX === 'hidden',
				lines: Math.round(
					label.getBoundingClientRect().height / Number.parseFloat(style.lineHeight) || 1
				),
				tooltip: label.getAttribute('title')
			};
		});
		// The placeholder's width as the field draws it: its own face,
		// weight and spacing.
		const field = getComputedStyle(input);
		const hint = getComputedStyle(input, '::placeholder');
		const pen = document.createElement('canvas').getContext('2d')!;
		pen.font = `${hint.fontStyle} ${hint.fontWeight} ${field.fontSize} ${field.fontFamily}`;
		const spacing = Number.parseFloat(field.letterSpacing) || 0;
		const placeholder =
			pen.measureText(input.placeholder).width + spacing * input.placeholder.length;
		// Every item of the bar with a box; the trail by what it draws (its
		// back chevron and its labels), as its own box spans a row of its
		// own.
		const extent = (els: Element[]): Box | null => {
			const boxes = els.map(box).filter((b) => b.width > 0);
			if (boxes.length === 0) return null;
			const left = Math.min(...boxes.map((b) => b.left));
			const right = Math.max(...boxes.map((b) => b.right));
			const top = Math.min(...boxes.map((b) => b.top));
			const bottom = Math.max(...boxes.map((b) => b.bottom));
			return { left, right, top, bottom, width: right - left, height: bottom - top };
		};
		const items = [...bar.children]
			.filter((el) => !el.classList.contains('topbar-measure'))
			.map((el) => {
				const trail = el.classList.contains('crumbs');
				const what = trail ? 'trail' : (el.getAttribute('class') ?? el.tagName).split(/\s+/)[0];
				return { what, box: trail ? extent([...el.children]) : box(el) };
			})
			.filter((i): i is { what: string; box: Box } => !!i.box && i.box.width > 0);
		const chip = bar.querySelector<HTMLElement>('.account-chip-trigger');
		const chipName = chip?.querySelector<HTMLElement>('.account-chip-name');
		return {
			// The window as the page has it: short of a scrollbar's width.
			window: window.innerWidth,
			inside: document.documentElement.clientWidth,
			rem: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
			fold: bar.dataset.fold ?? null,
			rows: bar.dataset.rows ?? null,
			bar: box(bar),
			barScrolls: bar.scrollWidth > bar.clientWidth + 1,
			pageScrolls:
				document.documentElement.scrollWidth > document.documentElement.clientWidth + 1,
			trail: crumbs ? box(crumbs) : null,
			labels,
			search: box(search),
			field: {
				width: input.clientWidth,
				placeholder,
				words: input.placeholder,
				value: input.value
			},
			items,
			chip: chip
				? {
						label: chip.getAttribute('aria-label'),
						tooltip: chip.getAttribute('title'),
						nameWhole:
							!!chipName &&
							chipName.getClientRects().length > 0 &&
							chipName.scrollWidth <= chipName.clientWidth
					}
				: null,
			badge: !!bar.querySelector('.update-badge'),
			speed: bar.querySelector('.dl-speed')?.textContent?.trim() ?? null
		};
	});
}

type Bar = NonNullable<Awaited<ReturnType<typeof readBar>>>;

const overlap = (a: Box, b: Box) =>
	Math.min(a.right, b.right) - Math.max(a.left, b.left) > 0.5 &&
	Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 0.5;

/** Everything the bar guarantees in one reading. `oneRow` is the bar's
 *  height on one row, where known. */
function expectGuarantee(bar: Bar, at: string, oneRow: number | null) {
	// The label that gives way keeps its room.
	const title = bar.labels.find((l) => l.yields);
	expect(title, `${at}: a label gives way`).toBeDefined();
	if (!title) return;
	const owed = title.titleSlot ? Math.min(TITLE_MIN_REM * bar.rem, title.whole) : title.whole;
	expect(
		title.shown,
		`${at}: "${title.text}" shows ${title.shown.toFixed(1)}px of ${title.whole}px (owed ${owed.toFixed(1)}px; fold "${bar.fold}")`
	).toBeGreaterThanOrEqual(owed - 0.5);
	for (const label of bar.labels) {
		expect(label.lines, `${at}: "${label.text}" is on one line`).toBe(1);
		expect(label.ellipsis, `${at}: "${label.text}" would be cut with an ellipsis`).toBe(true);
		if (!label.yields) expect(label.cut, `${at}: "${label.text}" is whole`).toBe(false);
		expect(
			label.tooltip,
			`${at}: "${label.text}" carries its text as a tooltip exactly while it is cut`
		).toBe(label.cut ? label.text : null);
	}

	// The placeholder, whole.
	expect(bar.field.words.trim().length, `${at}: the field has a placeholder`).toBeGreaterThan(0);
	expect(
		bar.field.width,
		`${at}: the field (${bar.field.width}px) holds its placeholder "${bar.field.words}" (${bar.field.placeholder.toFixed(1)}px)`
	).toBeGreaterThanOrEqual(bar.field.placeholder - 1.5);

	// Apart, inside the window, nothing scrolling sideways.
	for (const [i, a] of bar.items.entries()) {
		expect(a.box.left, `${at}: the ${a.what} starts inside the window`).toBeGreaterThanOrEqual(
			-0.5
		);
		expect(a.box.right, `${at}: the ${a.what} ends inside the window`).toBeLessThanOrEqual(
			bar.inside + 0.5
		);
		for (const b of bar.items.slice(i + 1)) {
			expect(overlap(a.box, b.box), `${at}: the ${a.what} and the ${b.what} overlap`).toBe(false);
		}
	}
	expect(bar.barScrolls, `${at}: the bar does not scroll sideways`).toBe(false);
	expect(bar.pageScrolls, `${at}: the page does not scroll sideways`).toBe(false);

	// The rows: settled, and the second the trail's alone.
	const two = (bar.fold ?? '').split(' ').includes('tworows');
	expect(bar.rows, `${at}: the bar says how many rows it settled on`).toBe(two ? '2' : '1');
	if (two && bar.trail) {
		for (const item of bar.items.filter((i) => i.what !== 'trail' && i.what !== 'winctl')) {
			expect(
				bar.trail.top,
				`${at}: the trail's row is under the ${item.what}`
			).toBeGreaterThanOrEqual(item.box.bottom - 0.5);
		}
		// The two rows start at the same edge: the pill, first in the
		// first row, where the trail draws its first item (its box reaches
		// out past the row's edge by its own padding, less a couple of px).
		const drawn = bar.items.find((i) => i.what === 'trail')!.box;
		expect(
			Math.abs(bar.search.left - drawn.left),
			`${at}: the pill starts at ${bar.search.left.toFixed(1)}px, the trail's row at ${drawn.left.toFixed(1)}px`
		).toBeLessThan(2);
	}
	if (oneRow !== null) {
		const expected = oneRow + (two ? ROW_TWO_REM * bar.rem : 0);
		expect(
			Math.abs(bar.bar.height - expected),
			`${at}: the bar is ${bar.bar.height.toFixed(1)}px tall on ${two ? 'two rows' : 'one'} (one row: ${oneRow.toFixed(1)}px)`
		).toBeLessThan(1);
	}

	// The account's name, while the chip shows less of it, on its tooltip.
	if (bar.chip) {
		expect(
			bar.chip.tooltip,
			`${at}: the chip's tooltip while its name shows ${bar.chip.nameWhole ? 'whole' : 'in part or not at all'}`
		).toBe(bar.chip.nameWhole ? null : bar.chip.label);
	}
}

const field = (page: Page) => page.locator('.topbar-search input');

/** Off everything: nothing hovered, nothing focused. */
async function rest(page: Page, height: number) {
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await page.mouse.move(2, height - 2);
	await settle(page);
}

/** The pill idle, focused and left holding a query, each read. */
async function readStates(page: Page, height: number) {
	await field(page).fill('');
	await rest(page, height);
	const idle = (await readBar(page))!;
	await field(page).focus();
	await settle(page);
	const focused = (await readBar(page))!;
	await field(page).fill(QUERY);
	await rest(page, height);
	const held = (await readBar(page))!;
	await field(page).fill('');
	await rest(page, height);
	return { idle, focused, held };
}

/** Walks `windows`, in the face as drawn and then wider, reading the
 *  bar in each of the pill's states and holding it to the guarantee.
 *  Answers the folds seen, by window and face. */
async function walk(
	page: Page,
	where: string,
	windows: readonly (readonly [number, number])[],
	expectRow: (bar: Bar, at: string) => void = () => {}
) {
	const seen: Record<string, string> = {};
	for (const wider of [false, true]) {
		await widerLetters(page, wider);
		// One row's height, where the bar has room for one.
		await sizeViewport(page, LARGEST[0], LARGEST[1]);
		await rest(page, LARGEST[1]);
		const roomy = (await readBar(page))!;
		const oneRow = roomy.rows === '1' ? roomy.bar.height : null;
		for (const [width, height] of windows) {
			await sizeViewport(page, width, height);
			const face = wider ? ', wider letters' : '';
			const states = await readStates(page, height);
			for (const [state, bar] of Object.entries(states)) {
				const at = `${where}, ${width}×${height}${face}, ${state}`;
				expect(bar.window, `${at}: measured at the window asked for`).toBe(width);
				expectGuarantee(bar, at, oneRow);
				expectRow(bar, at);
			}
			// The pill's width is the window's: the same in every state.
			for (const state of ['focused', 'held'] as const) {
				expect(
					Math.abs(states[state].search.width - states.idle.search.width),
					`${where}, ${width}×${height}${face}: the pill ${state} is ${states[state].search.width.toFixed(1)}px, idle ${states.idle.search.width.toFixed(1)}px`
				).toBeLessThan(0.5);
			}
			seen[`${width}${face}`] = `${states.idle.fold}|${states.idle.rows}`;
		}
	}
	await widerLetters(page, false);
	return seen;
}

/** How many of the fold's steps a `data-fold` value takes. */
const FOLD_ORDER_OF = (fold: string | null) => (fold ?? '').split(' ').filter(Boolean).length;

/** Whether every family the page names is drawn in DejaVu. */
function drawnInDejavu(page: Page) {
	return page.evaluate(() => {
		const c = document.createElement('canvas').getContext('2d')!;
		const width = (family: string) => {
			c.font = `16px ${family}`;
			return c.measureText('The top bar leaves the title its room').width;
		};
		const named = (stack: string) =>
			stack
				.split(',')
				.map((f) => f.trim())
				.filter((f) => /^['"]/.test(f));
		const css = getComputedStyle(document.documentElement);
		const sans = width('"DejaVu Sans"');
		return named(css.getPropertyValue('--font-body')).every(
			(f) => width(`${f}, sans-serif`) === sans
		);
	});
}

async function launchOnce(
	l: Launch,
	held: { show: Held; franchise: Held },
	onLaunch: (app: ElectronApplication) => void
) {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-topbar-crowded-'));
	writeReplayConfig(profile, `locale = "${l.locale}"\n`);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		XDG_STATE_HOME: path.join(profile, 'state'),
		XDG_CONFIG_HOME: path.join(profile, 'config'),
		XDG_CACHE_HOME: path.join(profile, 'cache'),
		XDG_DATA_HOME: path.join(profile, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
	if (l.dejavu) {
		// A machine whose only fonts are DejaVu: every family the page asks
		// for falls back to DejaVu Sans, Serif or Sans Mono.
		const conf = path.join(profile, 'fonts.conf');
		fs.writeFileSync(
			conf,
			[
				'<?xml version="1.0"?>',
				'<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
				'<fontconfig>',
				`<dir>${DEJAVU}</dir>`,
				`<cachedir>${path.join(profile, 'fontconfig')}</cachedir>`,
				'<alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>',
				'<alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>',
				'<alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>',
				'</fontconfig>',
				''
			].join('\n')
		);
		env.FONTCONFIG_FILE = conf;
	}
	const app = await launchPackagedApp(env, { profile });
	onLaunch(app);
	// Signed in to MyAnimeList, as the keyring answers the main process.
	await app.evaluate(({ ipcMain }, username) => {
		ipcMain.removeHandler('ani-gui:account:get-token');
		ipcMain.handle('ani-gui:account:get-token', (_e, provider: string) =>
			provider === 'mal'
				? {
						ok: true,
						payload: {
							access_token: 'stub',
							refresh_token: 'stub',
							expires_at_epoch_s: 4_102_444_800,
							user_id: '1',
							username,
							avatar_url: null
						}
					}
				: { ok: false, kind: 'not_found' }
		);
	}, USERNAME);
	const page = await appWindow(app);
	await page.emulateMedia({ reducedMotion: 'reduce' });
	return { app, page, profile };
}

/** The app in `l`'s language and face, on the player at `l.episode`,
 *  signed in, an update waiting and a download running. */
async function onTheCrowdedPlayer(
	l: Launch,
	run: (page: Page, held: { show: Held; franchise: Held }) => Promise<void>
) {
	const media = await mediaServer();
	const held = { show: new Held(), franchise: new Held() };
	let pending: ElectronApplication | null = null;
	try {
		const { app, page, profile } = await withColdLaunchRetry(
			async () => {
				const launched = await launchOnce(l, held, (a) => (pending = a));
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
		try {
			const episode = {
				...continueKitsuEpisode6,
				id: `ep-${l.episode}`,
				number: l.episode,
				relative_number: l.episode,
				canonical_title: `Episode ${l.episode}`,
				length: 24
			};
			const play = await routeRealPlay(page, {
				profile,
				settings: { locale: l.locale, use_custom_player_controls: true },
				stream: { upstreamUrl: `${media.origin}/master.m3u8`, mediaKind: 'hls' },
				show: { match: show, episode }
			});
			const franchise = franchiseAnswer();
			await page.route('**/api/**', async (r) => {
				const p = new URL(r.request().url()).pathname;
				const j = (body: unknown) =>
					answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
				if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
				if (p === `/api/kitsu/anime/${show.id}`) {
					await held.show.wait();
					return j(show);
				}
				if (p.startsWith('/api/watch-order/') && p.endsWith('/franchise')) {
					await held.franchise.wait();
					return j(franchise);
				}
				if (p === '/api/kitsu/search') return j([show]);
				if (p === '/api/kitsu/search/page') return j({ hits: [show], next_offset: null });
				if (p === '/api/availability/batch') {
					const { kitsu_ids } = r.request().postDataJSON() as { kitsu_ids: string[] };
					return j({
						cached: Object.fromEntries(kitsu_ids.map((id) => [id, true])),
						playable_episode_counts: {}
					});
				}
				if (p.startsWith('/api/update-check')) {
					return j({
						tag: 'v99.0.0',
						name: 'v99.0.0',
						url: 'https://github.com/JoaoPucci/ani-gui/releases/tag/v99.0.0',
						publishedAt: '2026-01-01T00:00:00Z',
						body: 'Notes on the release.'
					});
				}
				// Every download request is stubbed: nothing is written.
				if (p === '/api/download/default-dir') {
					return j(path.join(os.tmpdir(), 'ani-gui-e2e-downloads'));
				}
				if (p === '/api/external-player/standard') {
					const kind = new URL(r.request().url()).searchParams.get('kind');
					return j({ name: kind === 'custom' ? null : kind, path: null, supported: kind !== 'iina' });
				}
				return r.fallback();
			});
			const url = page.url();
			await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
			await page.goto('about:blank');
			await page.goto(url, { waitUntil: 'domcontentloaded' });
			await playDownloadStreams(page);
			await sizeViewport(page, 1280, 800);
			if (l.dejavu) {
				expect(existsSync(DEJAVU), `the DejaVu fonts are at ${DEJAVU}`).toBe(true);
				expect(await drawnInDejavu(page), 'the page is drawn in DejaVu').toBe(true);
			}

			// A download, started from the show's page as a reader starts one.
			await follow(page, `/anime/${show.id}`);
			const download = page.getByRole('button', {
				name: message(l.locale, 'detail', 'download_button'),
				exact: true
			});
			await expect(download).toBeEnabled({ timeout: 20_000 });
			await download.click();
			const dialog = page.getByRole('dialog');
			await expect(dialog).toBeVisible();
			await dialog
				.getByRole('button', { name: message(l.locale, 'download', 'button_confirm') })
				.click();
			await expect(dialog).toHaveCount(0);
			await expect
				.poll(() =>
					page.evaluate(() => (window as unknown as { __dlStreams: unknown[] }).__dlStreams.length)
				)
				.toBe(1);
			await page.evaluate((rate) => {
				const [s] = (
					window as unknown as { __dlStreams: { emit(t: string, d: unknown): void }[] }
				).__dlStreams;
				s.emit('progress', { line: 'Playing episode 1' });
				s.emit('progress', { line: `status.download.rate ${Math.round(rate)}` });
			}, WIDEST_RATE);

			// Then to the player, from Continue Watching.
			await page.locator('a.brand').click();
			await playFromContinue(page, play);
			await expect(page.locator('.now-playing .np-show')).toHaveText(TITLE, { timeout: 30_000 });
			await page.evaluate(() => document.querySelector('video')?.pause());

			// The crowd, all there.
			await expect(page.locator('.account-chip-trigger')).toBeVisible({ timeout: 15_000 });
			await expect(page.locator('.update-badge')).toBeVisible({ timeout: 15_000 });
			const speed = message(l.locale, 'download', 'speed_kbps', {
				value: new Intl.NumberFormat(l.locale).format(1023)
			});
			await expect(page.locator('.topbar .dl-speed')).toHaveText(speed, { timeout: 15_000 });
			await expect(page.locator('.account-chip-trigger')).toHaveAttribute(
				'aria-label',
				message(l.locale, 'account', 'chip_aria_label', { username: USERNAME })
			);
			await run(page, held);
		} finally {
			await stopApp(app);
		}
	} finally {
		media.close();
	}
}

const LAUNCHES: Launch[] = LOCALES.flatMap((locale) =>
	[false, true].map((dejavu) => ({ locale, dejavu, episode: 1024 }))
).concat([false, true].map((dejavu) => ({ locale: 'ru', dejavu, episode: 148 })));

for (const l of LAUNCHES) {
	const face = l.dejavu ? 'DejaVu' : "the machine's face";
	test(`the top bar's most crowded row leaves the title its room (${l.locale}, ${face}, episode ${l.episode})`, async () => {
		test.setTimeout(420_000);
		await onTheCrowdedPlayer(l, async (page, held) => {
			const episodeLabel = message(l.locale, 'play', 'head_title_episode_prefix', {
				episode: String(l.episode)
			});
			const where = `${l.locale}, ${face}, the player at episode ${l.episode}`;
			const seen = await walk(page, where, WINDOWS, (bar, at) => {
				expect(
					bar.labels.map((label) => label.text),
					`${at}: Home, the show, the episode`
				).toEqual([bar.labels[0]?.text, TITLE, episodeLabel]);
				expect(bar.labels[1]?.yields, `${at}: the title gives way`).toBe(true);
				expect(bar.chip, `${at}: the account's chip`).not.toBeNull();
				expect(bar.badge, `${at}: the update badge`).toBe(true);
				expect(bar.speed, `${at}: the download's speed`).not.toBeNull();
			});
			// Both shapes, seen: two rows at the smallest window, one, and
			// nothing given up, at the largest. The second row is the
			// smaller windows' alone: from 1280 the player keeps one.
			expect(seen[`${SMALLEST[0]}`], `${where}: the smallest window`).toMatch(/tworows.*\|2$/);
			expect(seen[`${LARGEST[0]}`], `${where}: the largest window`).toBe('|1');
			for (const [width] of WINDOWS.filter(([w]) => w >= 1280)) {
				expect(seen[`${width}`], `${where}, ${width}: one row`).toMatch(/\|1$/);
			}

			// An item beside the trail going takes no step back: the page
			// does not move by a row under the show. The download's speed
			// goes (a batch between two episodes) and comes back; only the
			// window changing gives the steps back. Walked in 8px steps
			// across the band where the speed alone decides a step.
			let decided = 0;
			for (let width = SMALLEST[0]; width <= 1440; width += 8) {
				const at = `${where}, ${width}×${SMALLEST[1]}`;
				await sizeViewport(page, width, SMALLEST[1]);
				await rest(page, SMALLEST[1]);
				const before = (await readBar(page))!;
				const content = () =>
					page.evaluate(() => document.querySelector('main')?.getBoundingClientRect().top ?? null);
				const top = await content();
				await page.evaluate(() => {
					const speed = document.querySelector('.topbar .dl-speed')!;
					const w = window as unknown as { __speed: [Element, Node, Node | null] };
					w.__speed = [speed, speed.parentNode!, speed.nextSibling];
					speed.remove();
				});
				await settle(page);
				const gone = (await readBar(page))!;
				expect(gone.speed, `${at}: the speed has gone`).toBeNull();
				expect(gone.fold, `${at}: the bar keeps its steps`).toBe(before.fold);
				expect(await content(), `${at}: the page stays where it was`).toBe(top);
				// The window changing: the row has the room for good.
				await sizeViewport(page, width + 1, SMALLEST[1]);
				await sizeViewport(page, width, SMALLEST[1]);
				const roomy = (await readBar(page))!;
				if (FOLD_ORDER_OF(roomy.fold) < FOLD_ORDER_OF(before.fold)) decided += 1;
				await page.evaluate(() => {
					const w = window as unknown as { __speed: [Element, Node, Node | null] };
					const [speed, parent, next] = w.__speed;
					parent.insertBefore(speed, next);
				});
				await settle(page);
				const back = (await readBar(page))!;
				expect(back.fold, `${at}: the speed back, the steps it takes are back`).toBe(
					before.fold
				);
				expectGuarantee(back, `${at}, the speed back`, null);
			}
			expect(decided, `${where}: a window where the speed alone decides a step`).toBeGreaterThan(
				0
			);

			// On two rows the trail is still first in the bar as Tab walks it:
			// from the window's back button, Tab reaches the trail's links
			// before the search field.
			await sizeViewport(page, SMALLEST[0], SMALLEST[1]);
			await rest(page, SMALLEST[1]);
			const order = await page.evaluate(() => {
				const bar = document.querySelector('header.topbar')!;
				const stops = [
					...bar.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input')
				].filter((el) => el.getClientRects().length > 0 && el.tabIndex >= 0);
				return stops.map((el) =>
					el.closest('.crumbs') ? 'trail' : el.tagName === 'INPUT' ? 'search' : 'other'
				);
			});
			const firstTrail = order.indexOf('trail');
			expect(firstTrail, `${where}: the trail has links`).toBeGreaterThanOrEqual(0);
			expect(firstTrail, `${where}: the trail comes before the search field`).toBeLessThan(
				order.indexOf('search')
			);
			await page.locator('.topbar .crumbs a').first().focus();
			await page.keyboard.press('Tab');
			expect(
				await page.evaluate(() => !!document.activeElement?.closest('.crumbs')),
				`${where}: Tab from Home stays in the trail, on the show`
			).toBe(true);

			if (l.episode !== 1024) return;
			// The other pages with a trail, at the smallest window, at 1152
			// and at 1280, with the same row.
			// Each with the rows it takes, by window: the second row at the
			// smallest window alone where the trail is two labels, to 1152
			// on the franchise page, whose trail is three, as the player's,
			// and never on Home, whose trail is one word. A show opened from
			// a search names the search in its trail too, a label longer.
			const pages: [string, () => Promise<void>, Record<number, 1 | 2>][] = [
				[
					'a show opened from a search',
					async () => {
						await follow(page, `/search?q=frieren`);
						const hit = page.locator(`a[href$="/anime/${show.id}"]`).first();
						await expect(hit).toBeVisible({ timeout: 20_000 });
						await hit.click();
						await page.waitForURL(new RegExp(`/anime/${show.id}$`));
						await expect(page.locator('.crumbs li.yields')).toHaveText(TITLE, {
							timeout: 20_000
						});
					},
					{ 1280: 1 }
				],
				[
					'the franchise page',
					async () => {
						await follow(page, `/anime/${show.id}/franchise`);
						await expect(page.locator('.crumbs li.yields')).toHaveText(TITLE, {
							timeout: 20_000
						});
					},
					// Three labels, as on the player: two rows to 1152.
					{ 960: 2, 1152: 2, 1280: 1 }
				],
				['Search', () => follow(page, '/search?q=frieren'), { 960: 2, 1152: 1, 1280: 1 }],
				// Settings is a longer word in Spanish, Portuguese and Russian:
				// at 1152 its row depends on the language.
				['Settings', () => follow(page, '/settings'), { 960: 2, 1280: 1 }],
				['the account page', () => follow(page, '/account'), { 960: 2, 1152: 1, 1280: 1 }],
				['Home', () => follow(page, '/'), { 960: 1, 1152: 1, 1280: 1 }]
			];
			// A page that names itself alone is walked at every window to
			// 1280: its name is owed all of itself, which the row may only
			// have on one row somewhere between.
			const ALONE = ['Search', 'Settings', 'the account page'];
			for (const [name, go, rows] of pages) {
				await go();
				await settle(page);
				const at = `${l.locale}, ${face}, ${name}`;
				const windows = ALONE.includes(name)
					? WINDOWS.filter(([w]) => w <= 1280)
					: [SMALLEST, [1152, 720] as const, [1280, 800] as const];
				const seen = await walk(page, at, windows);
				for (const [width, n] of Object.entries(rows)) {
					expect(seen[width]?.split('|')[1], `${at}, ${width}: rows (${seen[width]})`).toBe(
						String(n)
					);
				}
			}

			// A page landing moves no item of the bar: the show's page and
			// its franchise page, the read held while the trail holds the
			// title's place.
			for (const [width, height] of [[1280, 800], SMALLEST] as const) {
				for (const [name, href, gate] of [
					["the show's page", `/anime/${show.id}`, held.show],
					['the franchise page', `/anime/${show.id}/franchise`, held.franchise]
				] as const) {
					const at = `${l.locale}, ${face}, ${name}, ${width}×${height}`;
					await follow(page, '/settings');
					await sizeViewport(page, width, height);
					await rest(page, height);
					gate.hold();
					const asked = gate.asked;
					await follow(page, href);
					await expect.poll(() => gate.asked, `${at}: the read was asked`).toBeGreaterThan(asked);
					await expect(page.locator('.crumbs li.title-slot')).toHaveText(
						message(l.locale, 'breadcrumb', 'anime')
					);
					await rest(page, height);
					const waiting = (await readBar(page))!;
					gate.release();
					await expect(page.locator('.crumbs li.title-slot')).toHaveText(TITLE, {
						timeout: 20_000
					});
					await rest(page, height);
					const landed = (await readBar(page))!;
					expect(landed.fold, `${at}: the bar folds as it did while the page was read`).toBe(
						waiting.fold
					);
					for (const item of waiting.items.filter((i) => i.what !== 'trail')) {
						const now = landed.items.find((i) => i.what === item.what);
						expect(now, `${at}: the ${item.what} is still there`).toBeDefined();
						expect(
							[now!.box.left, now!.box.top, now!.box.width],
							`${at}: the ${item.what} stays where it stood`
						).toEqual([item.box.left, item.box.top, item.box.width]);
					}
					expectGuarantee(landed, at, null);
				}
			}

			// A page arrived at folds as the window folds it, with nothing
			// else changing: the steps the page before took, and those a
			// trail drawn on the way took, are given back once the page has
			// its own. On the way to the player from a show opened from a
			// search, the trail names the search for a moment. Each arrival
			// is read, then read again after the window changes by a pixel
			// and back, which settles the bar afresh.
			// The show opened from the search, at the page of its episodes
			// that lists the one the history is at: twelve to a page, the
			// show's page's UI_PAGE_SIZE (routes/anime/[id]/+page.svelte).
			// Its trail names the search, which the next page's names too
			// until the layout has reset it.
			const fromSearch = async () => {
				await follow(page, `/search?q=frieren`);
				await expect(page.locator(`a[href$="/anime/${show.id}"]`).first()).toBeVisible({
					timeout: 20_000
				});
				await follow(page, `/anime/${show.id}?page=${Math.ceil(l.episode / 12)}`);
				await expect(page.locator('.crumbs li.yields')).toHaveText(TITLE, { timeout: 20_000 });
				await expect(
					page.locator('.crumbs').getByText(message(l.locale, 'breadcrumb', 'search'), {
						exact: true
					}),
					`${l.locale}, ${face}: the show's trail names the search it was opened from`
				).toBeVisible();
			};
			const franchise = async () => {
				await follow(page, `/anime/${show.id}/franchise`);
				await expect(page.locator('.crumbs li.yields')).toHaveText(TITLE, { timeout: 20_000 });
			};
			const arrivals: [string, () => Promise<void>, () => Promise<void>][] = [
				[
					'the player, from a show opened from a search',
					fromSearch,
					async () => {
						// The episode the history is at, from the show's list.
						const tile = page.locator('main button.ep-tile', {
							has: page.locator('.ep-frame-num-val', { hasText: String(l.episode) })
						});
						await expect(tile).toBeVisible({ timeout: 20_000 });
						await tile.click();
						await page.waitForURL(/\/play\//, { timeout: 30_000 });
						await expect(page.locator('.now-playing .np-show')).toHaveText(TITLE, {
							timeout: 30_000
						});
						await page.evaluate(() => document.querySelector('video')?.pause());
					}
				],
				['the franchise page, from a show opened from a search', fromSearch, franchise],
				['Search, from the franchise page', franchise, () => follow(page, '/search?q=frieren')]
			];
			// Arrivals from a page that folds further than the one arrived
			// at: at least one, so the check gives steps back somewhere.
			let fromFurther = 0;
			for (const [width, height] of [SMALLEST, [1152, 720], [1280, 800]] as const) {
				await sizeViewport(page, width, height);
				for (const [name, before, go] of arrivals) {
					const at = `${l.locale}, ${face}, ${name}, ${width}×${height}`;
					await before();
					await rest(page, height);
					const left = (await readBar(page))!;
					await go();
					await rest(page, height);
					const arrived = (await readBar(page))!;
					await sizeViewport(page, width + 1, height);
					await sizeViewport(page, width, height);
					await rest(page, height);
					const settled = (await readBar(page))!;
					expect(
						`${arrived.fold}|${arrived.rows}`,
						`${at}: the page arrived at folds as the window folds it`
					).toBe(`${settled.fold}|${settled.rows}`);
					if (FOLD_ORDER_OF(left.fold) > FOLD_ORDER_OF(settled.fold)) fromFurther += 1;
				}
			}
			expect(
				fromFurther,
				`${l.locale}, ${face}: an arrival from a page folded further`
			).toBeGreaterThan(0);
		});
	});
}
