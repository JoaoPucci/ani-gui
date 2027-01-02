/**
 * An episode tile's meta line fits its tile, in every locale.
 *
 * Under its title, an episode tile on a show's page, and an episode
 * card in the player's strip, say one short thing: the episode's
 * length, when an unaired one airs ("Выйдет 28 сент."), or that the
 * streaming catalogue does not list one yet ("Пока нет в каталоге").
 * The words differ in length from locale to locale, and the tile is at
 * its narrowest at the smallest window the app opens.
 *
 * Layout is the subject, so this runs in the packaged app's Chromium,
 * in each of the app's four locales. A show's page is walked at three
 * windows: a common desktop size, a narrow one, and the smallest the
 * app opens (electron/lib/app-window.cjs), each a second time with the
 * line's letters set wider, standing in for a face wider than the
 * one the app ships. The player's strip is walked at the smallest. A show of twelve episodes is answered so that
 * the catalogue lists seven, nine have aired and the tenth airs on the
 * 28th of September: episodes 8 and 9 are not listed yet, 10 gives its
 * airing date (September's short name is the longest in Spanish and
 * ties the longest in Russian; in English and Portuguese every short
 * month has the same letters) and
 * 11 and 12 are unaired. For each of those tiles, the meta line's words
 * sit on one line, inside the tile, and the line does not overflow its
 * box. The not-listed and airing labels on a show's page read as
 * capitals, which they get from `text-transform` and not from a font's
 * small capitals (frontend/tests/lint/font-caps.test.ts says why). They
 * are set at the size of the line they stand on, the same as a tile's
 * length ("24m"), never smaller: a label two thirds of that size was
 * 8px on the page. And a tile that carries one is as tall as a tile
 * that gives a length, with its words resting where the length does.
 * How much wider a face the walk stands in for: six hundredths of an
 * em between letters, which on the longest label here adds 15px; a
 * face wider than that by more is not covered. A
 * card in the player's strip is narrower (five to a row): its
 * episode number keeps one line, and its words may take two, an airing
 * date three, inside the card and without overflowing, with the dot before them on
 * their line, not left at the end of the number's. The card's line is
 * at the scale's smallest size too, 12px, which is why three: at the
 * smallest window a card's line holds eleven letters of that size, and
 * the longest label ("Estreia em 28 de set.") breaks twice. Episodes 6 and 7, aired and
 * listed, give their length (6 is the one playing).
 *
 * Each walk runs with the video sources' rollout switch off and on.
 * With it on, episodes 8 and 9 say instead that they cannot be played
 * right now, and what a click does ("Check again"). On a show's page
 * that is two lines by design: the tile may grow by that second line
 * and no more, and its words stay inside it. The player's card is too
 * narrow for those words: it says one ("Unavailable"), in at most two
 * lines, and its tooltip, which is also its description to a screen
 * reader, keeps the whole sentence. In every card of the strip, no
 * word is broken across lines, and a dot drawn is on its words' line.
 *
 * Every API request is stubbed, but for the player's play and stream,
 * which run on the backend's replay of a seeded row (see real-play.ts).
 */
import { type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
	appInfo,
	continueKitsuEpisode6,
	continueKitsuMatch,
	defaultSettings,
	topRated,
	trending
} from './fixtures/kitsu';
import { SWITCH_STATES, expectSwitch, sourcesSwitch } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';
import { answer } from './stubs';

const LOCALES = ['en', 'pt-BR', 'es-419', 'ru'] as const;

/** Each locale in each state of the video sources' rollout switch. */
const CASES = SWITCH_STATES.flatMap((state) => LOCALES.map((locale) => ({ ...state, locale })));

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The show: airing, twelve episodes. */
const show = { ...continueKitsuMatch, status: 'current', episode_count: 12 };

/** A message of the frontend's, in `locale`. */
function message(locale: string, namespace: string, key: string): string {
	const file = path.join(__dirname, '..', '..', 'frontend', 'messages', locale, `${namespace}.json`);
	const text = (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>)[key];
	if (typeof text !== 'string') throw new Error(`no ${namespace}.${key} in ${locale}`);
	return text;
}

/** 28 September, next year: a month whose short name is long. */
const AIRS_AT = Math.floor(Date.UTC(new Date().getUTCFullYear() + 1, 8, 28, 12) / 1000);

const episodes = Array.from({ length: 12 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`,
	length: 24,
	// A picture on every tile, so the meta line carries the words: a
	// tile with no picture, or whose picture failed, says when it airs
	// in the picture's place instead.
	thumbnail: {
		...continueKitsuEpisode6.thumbnail,
		original: `https://example.invalid/${i + 1}.jpg`
	}
}));

const airing = {
	aired: 9,
	next_episode: 10,
	next_airing_at: AIRS_AT,
	upcoming: [{ episode: 10, airing_at: AIRS_AT }]
};

/** A 1×1 PNG: the picture every tile's still is answered with. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

/** Answers the show, its episodes, their pictures, the catalogue's
 *  count and the schedule; every other request falls back to the
 *  routes before. */
async function routeShow(page: Page) {
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === `/api/kitsu/anime/${show.id}`) return j(show);
		if (p.startsWith('/api/kitsu/episodes/')) return j(episodes);
		if (p.startsWith('/api/kitsu/airing/')) return j(airing);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 7, extra_episodes: [] });
		}
		if (p.startsWith('/api/image')) {
			return answer(r, { status: 200, contentType: 'image/png', body: PIXEL });
		}
		return r.fallback();
	});
}

async function sizeViewport(page: Page, width: number, height: number) {
	const cdp = await page.context().newCDPSession(page);
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		width,
		height,
		deviceScaleFactor: 0,
		mobile: false
	});
	await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

/** The meta line of `tile` against the tile's box: how many lines its
 *  words take, how far they reach past the tile's sides, and how far
 *  the line's content overflows its own box. */
function fit(tile: Locator, meta: string) {
	return tile.evaluate((el, sel) => {
		const line = el.querySelector(sel) as HTMLElement | null;
		if (!line) return null;
		const rects: DOMRect[] = [];
		const walker = document.createTreeWalker(line, NodeFilter.SHOW_TEXT);
		for (let t = walker.nextNode(); t; t = walker.nextNode()) {
			const range = document.createRange();
			range.selectNodeContents(t);
			rects.push(...Array.from(range.getClientRects()).filter((r) => r.width > 0));
		}
		// Lines: a rect below everything on the line before starts a new
		// one. Words in two faces on one baseline overlap vertically
		// without sharing a top.
		rects.sort((a, b) => a.top - b.top);
		let lines = 0;
		let bottom = -Infinity;
		for (const r of rects) {
			if (r.top >= bottom - 2) {
				lines++;
				bottom = r.bottom;
			} else bottom = Math.max(bottom, r.bottom);
		}
		const left = Math.min(...rects.map((r) => r.left));
		const right = Math.max(...rects.map((r) => r.right));
		const box = el.getBoundingClientRect();
		return {
			text: line.textContent?.trim() ?? '',
			rects: rects.length,
			lines,
			pastLeft: box.left - left,
			pastRight: right - box.right,
			overflow: line.scrollWidth - line.clientWidth
		};
	}, meta);
}

async function assertFits(tile: Locator, meta: string, at: string, maxLines = 1) {
	const f = await fit(tile, meta);
	expect(f, `${at}: the meta line is there`).not.toBeNull();
	if (!f) return;
	const where = `${at} "${f.text}"`;
	expect.soft(f.text.length, `${where}: says something`).toBeGreaterThan(0);
	expect.soft(f.rects, `${where}: its words are drawn`).toBeGreaterThan(0);
	expect
		.soft(f.lines, `${where}: on ${maxLines === 1 ? 'one line' : `at most ${maxLines} lines`}`)
		.toBeLessThanOrEqual(maxLines);
	expect.soft(f.pastLeft, `${where}: inside the tile on the left`).toBeLessThanOrEqual(0.5);
	expect.soft(f.pastRight, `${where}: inside the tile on the right`).toBeLessThanOrEqual(0.5);
	expect.soft(f.overflow, `${where}: does not overflow its line`).toBeLessThanOrEqual(0);
}

/** Sets the meta line's letters wider, or back: a stand-in for a face
 *  wider than the one the app ships. A constructed sheet: the window's
 *  policy refuses inline style. */
async function widerLetters(page: Page, wider: boolean) {
	await page.evaluate((on) => {
		const doc = document as Document & { metaWiderLetters?: CSSStyleSheet };
		const sheets = document.adoptedStyleSheets.filter((s) => s !== doc.metaWiderLetters);
		if (on) {
			doc.metaWiderLetters ??= new CSSStyleSheet();
			doc.metaWiderLetters.replaceSync(
				'.ep-meta, .ep-meta * { letter-spacing: calc(var(--tracking-meta) + 0.06em) !important; }'
			);
			sheets.push(doc.metaWiderLetters);
		}
		document.adoptedStyleSheets = sheets;
	}, wider);
}

/** A tile's meta line as it is laid out: the size of its words and of
 *  the line they stand on, how wide the words are, how tall the tile
 *  is, and how far under the tile's top its words end.
 *
 *  The tile is read at rest. Under the mouse a tile lifts and grows by
 *  a twenty-fifth, and its box as drawn is that much taller, its words
 *  that much wider and lower. Which tile is under the mouse is not the
 *  walk's to say: on the runner a tile stayed hovered after the test's
 *  mouse had been moved to the window's corner. So the tile's own
 *  transforms, and the transition that carries the lift, are held off
 *  for the read and given back after it, through the tile's style
 *  declaration (the window's policy refuses a style attribute written
 *  from script). A transform on something the tile stands in is not
 *  held off: `atRest` says whether the box that was read is the size
 *  the tile is laid out at, and the walk requires it. */
function row(tile: Locator) {
	return tile.evaluate((node) => {
		const el = node as HTMLElement;
		const line = el.querySelector('.ep-meta') as HTMLElement | null;
		const words = (line?.querySelector('span') ?? line) as HTMLElement | null;
		if (!line || !words) return null;
		const style = el.style;
		const styled = el.hasAttribute('style');
		const held = (['transform', 'translate', 'scale', 'rotate', 'transition'] as const).map(
			(name) => ({
				name,
				value: style.getPropertyValue(name),
				priority: style.getPropertyPriority(name)
			})
		);
		for (const { name } of held) style.setProperty(name, 'none', 'important');
		try {
			const range = document.createRange();
			range.selectNodeContents(words);
			const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0);
			if (rects.length === 0) return null;
			const box = el.getBoundingClientRect();
			return {
				size: parseFloat(getComputedStyle(words).fontSize),
				lineSize: parseFloat(getComputedStyle(line).fontSize),
				// Every line's words together: a label that wraps grows in its
				// lines as much as in its widest one.
				width: rects.reduce((sum, r) => sum + r.width, 0),
				line: rects[0].height,
				height: box.height,
				rests: Math.max(...rects.map((r) => r.bottom)) - box.top,
				// The box as drawn is the box as laid out. The laid-out size
				// is a whole number of pixels, which is within one of the box
				// on a display that is not scaled. A display scaled by a
				// fraction rounds in its own pixels as well, and the walk
				// has not been run on one, so two are allowed. A lifted tile
				// is about 12px wider and 10px taller.
				atRest:
					Math.abs(box.width - el.offsetWidth) < 2 && Math.abs(box.height - el.offsetHeight) < 2
			};
		} finally {
			// The transition comes back last, after the style has been
			// read with the transforms back: a tile under the mouse is
			// lifted again at once, not carried up a second time.
			for (const { name, value, priority } of held) {
				if (name === 'transition') continue;
				if (value) style.setProperty(name, value, priority);
				else style.removeProperty(name);
			}
			void getComputedStyle(el).transform;
			const transition = held.find((h) => h.name === 'transition');
			if (transition?.value) {
				style.setProperty('transition', transition.value, transition.priority);
			} else style.removeProperty('transition');
			if (!styled && style.length === 0) el.removeAttribute('style');
		}
	});
}

async function launchShow(locale: string, on: boolean) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const tmp = path.join(os.tmpdir(), `ani-gui-meta-fit-${process.pid}-${Date.now()}`);
			const config = path.join(tmp, 'config');
			fs.mkdirSync(path.join(config, 'ani-gui'), { recursive: true });
			fs.writeFileSync(path.join(config, 'ani-gui', 'config.toml'), `locale = "${locale}"\n`);
			const app = await launchPackagedApp(
				{
					...process.env,
					XDG_STATE_HOME: path.join(tmp, 'state'),
					XDG_CONFIG_HOME: config,
					XDG_CACHE_HOME: path.join(tmp, 'cache'),
					XDG_DATA_HOME: path.join(tmp, 'data'),
					ANI_GUI_UNATTENDED: '1'
				},
				{ profile: tmp, ...sourcesSwitch(tmp, on) }
			);
			pending = app;
			const page = await appWindow(app);
			await expectSwitch(page, on);
			await page.route('**/api/**', async (r) => {
				const p = new URL(r.request().url()).pathname;
				const j = (body: unknown) =>
					answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
				if (p === '/api/app-info') return j(appInfo);
				if (p === '/api/settings') {
					return r.request().method() === 'PUT'
						? answer(r, { status: 204 })
						: j({ ...defaultSettings, locale });
				}
				if (p === '/api/kitsu/trending-anilist') return j(trending);
				if (p === '/api/kitsu/top-rated') return j(topRated);
				if (p === '/api/history') return j([]);
				if (p === '/api/update-check') return answer(r, { status: 204 });
				return j(null);
			});
			await routeShow(page);
			pending = null;
			return { app, page };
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

/** The windows a show's page is walked at. */
const WINDOWS = [
	[1280, 800],
	[960, 720],
	[960, 600]
] as const;

for (const { locale, on, label: switchLabel } of CASES) {
	test(`a show's episode tiles fit their meta line at every window (${locale}${switchLabel})`, async () => {
		test.setTimeout(240_000);
		const { app, page } = await launchShow(locale, on);
		try {
			for (const [width, height] of WINDOWS) {
				await sizeViewport(page, width, height);
				await page.goto(new URL(`/anime/${show.id}`, page.url()).href, {
					waitUntil: 'domcontentloaded'
				});
				const tile = (n: number) => page.locator(`li[data-ep-num="${n}"] .ep-tile`);
				// The catalogue's count and the schedule are in.
				await expect(tile(8)).toHaveClass(/ep-tile-recheck/, { timeout: 15_000 });
				await expect(tile(10)).toHaveClass(/ep-tile-unaired/, { timeout: 15_000 });
				// With the switch on, the episodes the catalogue does not list
				// say they cannot be played right now, and what a click does,
				// on two lines by design (`.ep-held-label`).
				const held = (n: number) => on && (n === 8 || n === 9);
				const plain: Record<number, number> = {};
				for (const wider of [false, true]) {
					await widerLetters(page, wider);
					const at = `${locale}, ${width}x${height}${wider ? ', wider letters' : ''}`;
					for (const n of [6, 7, 8, 9, 10, 11, 12]) {
						await tile(n).scrollIntoViewIfNeeded();
						await assertFits(
							tile(n),
							'.ep-meta',
							`${at}, a show's episode ${n}`,
							held(n) ? 2 : 1
						);
					}
					// The mouse is put on a tile whose label is read, so a
					// machine where nothing else hovers a tile reads one that
					// is under the mouse too. That the tile stays hovered is
					// not required: on the runner the test's mouse has not
					// always been what decides it.
					await tile(8).hover();
					// Episode 7 gives its length: the line the labels are held to.
					const length = await row(tile(7));
					expect(length, `${at}: episode 7 gives its length`).not.toBeNull();
					if (!length) continue;
					expect(length.atRest, `${at}: episode 7 is read at rest`).toBe(true);
					for (const n of [8, 10, 11]) {
						const label = await row(tile(n));
						const where = `${at}, a show's episode ${n}`;
						expect(label, `${where}: has its label`).not.toBeNull();
						if (!label) continue;
						expect(label.atRest, `${where}: is read at rest`).toBe(true);
						expect
							.soft(label.size, `${where}: its label is the size of the line it stands on`)
							.toBe(label.lineSize);
						expect
							.soft(label.size, `${where}: its label is the size of a tile's length`)
							.toBe(length.size);
						if (held(n)) {
							// Its second line may make the tile taller, by no more
							// than that line (and the gap above it), and its words
							// stay inside the tile.
							expect
								.soft(label.height, `${where}: the tile grows by no more than one line`)
								.toBeLessThanOrEqual(length.height + length.line + 2.5);
							expect
								.soft(label.rests, `${where}: its label ends inside the tile`)
								.toBeLessThanOrEqual(label.height);
						} else {
							expect
								.soft(label.height, `${where}: the tile is as tall as one that gives a length`)
								.toBeCloseTo(length.height, 1);
							expect
								.soft(label.rests, `${where}: its label rests where a length does`)
								.toBeCloseTo(length.rests, 1);
						}
						// The wider letters reached the words.
						if (!wider) plain[n] = label.width;
						else {
							expect
								.soft(label.width, `${where}: the letters are set wider`)
								.toBeGreaterThan(plain[n] + 2);
						}
					}
				}
				await widerLetters(page, false);
			}
			// These two read as capitals, in every locale and in whatever
			// face draws them: the text's own, by `text-transform`. A font's
			// small capitals are no way to get them: many faces carry small
			// capitals for Latin letters alone, so on the machine's faces,
			// before the app shipped its own, the Russian label stayed
			// lower-case.
			const tile = (n: number) => page.locator(`li[data-ep-num="${n}"] .ep-tile`);
			for (const [n, label] of [
				[8, '.ep-not-listed-label'],
				[10, '.ep-unaired-label']
			] as const) {
				const caps = await tile(n)
					.locator(label)
					.evaluate((el) => {
						const style = getComputedStyle(el);
						return { transform: style.textTransform, fontCaps: style.fontVariantCaps };
					});
				expect
					.soft(caps, `${locale}, a show's episode ${n}: capitals of the text's own`)
					.toEqual({ transform: 'uppercase', fontCaps: 'normal' });
			}
		} finally {
			await stopApp(app);
		}
	});
}

/** A server for the captions media fixture (see player-start.spec.ts). */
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

for (const { locale, on, label: switchLabel } of CASES) {
	test(`the player's episode cards fit their meta line at the smallest window (${locale}${switchLabel})`, async () => {
		test.setTimeout(150_000);
		const media = await mediaServer();
		try {
			const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-meta-fit-player-'));
			writeReplayConfig(profile, `locale = "${locale}"\n`);
			const app = await launchPackagedApp(
				{
					...process.env,
					XDG_STATE_HOME: path.join(profile, 'state'),
					XDG_CONFIG_HOME: path.join(profile, 'config'),
					XDG_CACHE_HOME: path.join(profile, 'cache'),
					XDG_DATA_HOME: path.join(profile, 'data'),
					ANI_GUI_UNATTENDED: '1'
				},
				{ profile, ...sourcesSwitch(profile, on) }
			);
			try {
				const page = await appWindow(app);
				await expectSwitch(page, on);
				const play = await routeRealPlay(page, {
					profile,
					settings: { locale, use_custom_player_controls: true },
					stream: { upstreamUrl: `${media.origin}/master.m3u8`, mediaKind: 'hls' },
					show: { match: show, episode: episodes[5] }
				});
				await routeShow(page);
				await sizeViewport(page, 960, 600);
				await playFromContinue(page, play);
				// The strip shows the page of five holding the episode on
				// (6): 6 to 10.
				const card = (n: number) => page.locator(`li[data-ep-num="${n}"] .ep-card`);
				await expect(card(8)).toHaveClass(/ep-card-recheck/, { timeout: 30_000 });
				await expect(card(10)).toHaveClass(/ep-card-unaired/, { timeout: 15_000 });
				for (const n of [6, 7, 8, 9, 10]) {
					await card(n).scrollIntoViewIfNeeded();
					// A card is narrow at this window (five to a row): its
					// number keeps one line, and its words may take a second,
					// and an airing date a third, inside the card, never past
					// it. They are no smaller than the scale's smallest step
					// for it.
					expect
						.soft(
							await card(n)
								.locator('.ep-card-foot-len')
								.evaluate((el) => parseFloat(getComputedStyle(el).fontSize)),
							`${locale}, the player's episode ${n}'s words: at least 12px`
						)
						.toBeGreaterThanOrEqual(12);
					await assertFits(card(n), '.ep-card-foot-num', `${locale}, the player's episode ${n}`);
					// No word is broken across lines to fit the card.
					expect
						.soft(
							await card(n)
								.locator('.ep-card-foot-len')
								.evaluate((el) => {
									const range = document.createRange();
									const broken: string[] = [];
									const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
									for (let t = walk.nextNode(); t; t = walk.nextNode()) {
										const words = /\S+/g;
										for (let w = words.exec(t.textContent!); w; w = words.exec(t.textContent!)) {
											range.setStart(t, w.index);
											range.setEnd(t, w.index + w[0].length);
											const rows = new Set(
												Array.from(range.getClientRects(), (r) => Math.round(r.top))
											);
											if (rows.size > 1) broken.push(w[0]);
										}
									}
									return broken;
								}),
							`${locale}, the player's episode ${n}'s words: none broken across lines`
						)
						.toEqual([]);
					if (on && (n === 8 || n === 9)) {
						// One word on the card; the whole sentence where there
						// is room for it.
						const sentence = message(locale, 'detail', 'ep_held_tooltip');
						await expect
							.soft(card(n), `${locale}, the player's episode ${n}: its tooltip`)
							.toHaveAttribute('title', sentence);
						await expect
							.soft(card(n), `${locale}, the player's episode ${n}: its description`)
							.toHaveAccessibleDescription(sentence);
					}
					await assertFits(
						card(n),
						'.ep-card-foot-len',
						`${locale}, the player's episode ${n}'s words`,
						// The airing date, on episode 10, is the longest label.
						n === 10 ? 3 : 2
					);
					// The separator goes with the words: no line ends on it. It
					// is either an element of its own, which must sit on the
					// words' first line, or drawn before the words, which puts
					// it there.
					const dot = await card(n).evaluate((el) => {
						const w = el.querySelector('.ep-card-foot-len');
						if (!w) return { shown: false, apart: 0 };
						const d = el.querySelector('.ep-card-foot-dot');
						const range = document.createRange();
						range.selectNodeContents(w);
						const first = Array.from(range.getClientRects()).find((r) => r.width > 0);
						if (!d) {
							// Drawn before the words, the dot is on the line the
							// words' box starts on: the first word has to be on it
							// too, not on a line under a dot left alone.
							const before = getComputedStyle(w, '::before').content;
							return {
								shown: before.includes('·'),
								apart: first ? first.top - w.getBoundingClientRect().top : 0
							};
						}
						const dr = d.getBoundingClientRect();
						return {
							shown: true,
							apart: first ? Math.abs(dr.top + dr.height / 2 - (first.top + first.height / 2)) : 0
						};
					});
					// A card that cannot be played says its one word without
					// the dot, which beside it would wrap off on its own.
					if (!(on && (n === 8 || n === 9))) {
						expect.soft(dot.shown, `${locale}, the player's episode ${n}: shows its dot`).toBe(true);
					}
					expect
						.soft(
							dot.apart,
							`${locale}, the player's episode ${n}: its dot sits on its words' line`
						)
						.toBeLessThanOrEqual(4);
				}
			} finally {
				await stopApp(app);
			}
		} finally {
			media.close();
		}
	});
}
