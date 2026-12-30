/**
 * No text on the app's main pages is drawn under the smallest size the
 * tokens name.
 *
 * The type scale's smallest step is `--type-micro`, 12px
 * (frontend/src/lib/design/tokens.css). A lint over the stylesheets
 * (frontend/tests/lint/type-floor.test.ts) refuses a size written as a
 * length under it, and cannot see a size that depends on something
 * else: one in `em` or `%`, a `calc()`, a keyword. An episode tile's
 * "Not listed yet" was one of those, two thirds of its line's 12px:
 * 8px on the page. So the size is read where it ends up, in the
 * packaged app's Chromium.
 *
 * A launch per case walks Home (with a Continue Watching
 * card), a show's page
 * (with an episode the catalogue does not list yet and one that has
 * not aired, the two tiles whose labels were small), a search's
 * results, Settings, About, Account and the player's page with its
 * controls up, at a common desktop size and at the smallest window the
 * app opens, where a stylesheet could shrink text to fit. The smallest
 * is walked again in Russian, whose words run longest. Each case runs
 * in both states of the video sources' rollout switch: with it on, the
 * show's page holds the episode past the catalogue's count with a line
 * offering to check again and the player's strip with one word, Settings
 * lists the sources, and the walk adds Diagnostics with the sources'
 * section, all of which have to be among what was read. On each
 * page, every piece of text that is drawn has its size read from the
 * computed style of the element that holds it:
 *
 *   - each text node with something in it other than space, in an
 *     element that is rendered, not transparent and not clipped away
 *     to a pixel (a name kept for a screen reader);
 *   - what a `::before` or `::after` writes as a string;
 *   - a text field's value or placeholder, and a select's shown
 *     option, by the field's own size.
 *
 * None may be under 12px, and each page has to have had text to read:
 * a page that came up empty would otherwise pass. On the show's page
 * the two labels have to be among what was read.
 *
 * What it does not see:
 *
 *   - anything not on those pages in the state walked: a menu or a
 *     dialog not opened (the player's quality menu, the download and
 *     update dialogs), a toast, an error, the download button's badge.
 *     The lint holds the sizes written for those as lengths. Two such
 *     states are walked: Settings with the mark a saved change shows,
 *     and the player's captions menu, open, with a track for the deaf
 *     and hard of hearing in it (its tag is the menu's smallest text);
 *   - a placeholder given a size of its own by `::placeholder` (it is
 *     read at its field's), what `content` writes other than a string
 *     (a counter), and text that rests transparent until the mouse is
 *     over it;
 *   - text drawn smaller than its font size by a transform or `zoom`;
 *   - text in a picture, on a canvas or in an SVG's own `<text>`;
 *   - what the system draws: a tooltip, a native control's parts;
 *   - a locale other than English and Russian, and Russian at the
 *     desktop size: no stylesheet sizes text by language, so a third
 *     language would change which words wrap, not their size;
 *   - a window size other than the two walked;
 *   - the splash, which splash-stuck.spec.ts holds to the same floor
 *     in English, Russian and Brazilian Portuguese.
 *
 * Every API request is stubbed, but for the player's play and stream,
 * which run on the backend's replay of a seeded row (see real-play.ts).
 */
import { type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { continueKitsuEpisode6, continueKitsuMatch, topRated } from './fixtures/kitsu';
import { SWITCH_STATES, expectSwitch, sourcesSwitch } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';
import { answer } from './stubs';

/** The floor: `--type-micro`, in px. */
const FLOOR = 12;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The show: airing, twelve episodes. */
const show = { ...continueKitsuMatch, status: 'current', episode_count: 12 };

const AIRS_AT = Math.floor(Date.UTC(new Date().getUTCFullYear() + 1, 8, 28, 12) / 1000);

/** Where the episodes' pictures are said to be. */
const STILLS = 'https://example.invalid/';

/** A 1×1 PNG: the picture every tile's still is answered with. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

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
		original: `${STILLS}${i + 1}.jpg`
	}
}));

const airing = {
	aired: 9,
	next_episode: 10,
	next_airing_at: AIRS_AT,
	upcoming: [{ episode: 10, airing_at: AIRS_AT }]
};

/** Answers the show, its episodes, their pictures, the catalogue's
 *  count (seven of twelve), the schedule and a search, and lets the
 *  sources' list and their diagnostics ask the backend, which reads
 *  them from the scratch profile; every other request, another
 *  picture's among them, falls back to the routes before. */
async function routePages(page: Page) {
	await page.route('**/api/**', async (r) => {
		const url = new URL(r.request().url());
		const p = url.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === `/api/kitsu/anime/${show.id}`) return j(show);
		if (p.startsWith('/api/kitsu/episodes/')) return j(episodes);
		if (p.startsWith('/api/kitsu/airing/')) return j(airing);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 7, extra_episodes: [] });
		}
		if (p === '/api/kitsu/search/page') return j({ hits: topRated, next_offset: null });
		if (p === '/api/sources' || p === '/api/sources/diagnostics') return r.continue();
		if (p.startsWith('/api/image') && url.searchParams.get('url')?.startsWith(STILLS)) {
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

interface Drawn {
	/** How many pieces of text were read. */
	read: number;
	/** Those under the floor: what they say, their size in px, and the
	 *  element that holds them. */
	small: { text: string; size: number; on: string }[];
	/** Which of `need` hold text that was read. */
	met: string[];
}

/** Every piece of text the page draws, by the size it is drawn at. */
function drawnText(page: Page, need: readonly string[] = []): Promise<Drawn> {
	return page.evaluate(
		({ floor, need }) => {
			const name = (el: Element) =>
				`${el.tagName.toLowerCase()}${[...el.classList]
					.filter((c) => !c.startsWith('svelte-'))
					.map((c) => `.${c}`)
					.join('')}`;
			/** Rendered, not transparent, and not clipped away to a pixel. */
			const shows = (el: Element) => {
				if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
				for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
					const r = a.getBoundingClientRect();
					if ((r.width <= 1 || r.height <= 1) && getComputedStyle(a).overflow !== 'visible') {
						return false;
					}
				}
				return true;
			};
			const out: Drawn = { read: 0, small: [], met: [] };
			const met = new Set<string>();
			const take = (text: string, size: number, el: Element) => {
				out.read += 1;
				for (const sel of need) if (el.closest(sel)) met.add(sel);
				if (size < floor - 0.01) out.small.push({ text: text.slice(0, 40), size, on: name(el) });
			};
			const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
			for (let t = walker.nextNode(); t; t = walker.nextNode()) {
				const text = t.textContent?.trim() ?? '';
				const el = t.parentElement;
				if (!text || !el || el.closest('script, style, noscript, template, svg')) continue;
				const range = document.createRange();
				range.selectNodeContents(t);
				const drawn = Array.from(range.getClientRects()).some((r) => r.width > 0 && r.height > 0);
				if (!drawn || !shows(el)) continue;
				take(text, parseFloat(getComputedStyle(el).fontSize), el);
			}
			for (const el of Array.from(document.body.querySelectorAll('*'))) {
				if (el.closest('script, style, noscript, template, svg')) continue;
				// A field that shows text: not a checkbox or a slider, whose
				// value is not drawn.
				const typed =
					el instanceof HTMLTextAreaElement ||
					(el instanceof HTMLInputElement &&
						['text', 'search', 'number', 'email', 'url', 'tel', 'password'].includes(el.type));
				const field = typed
					? (el as HTMLInputElement).value || (el as HTMLInputElement).placeholder
					: el instanceof HTMLSelectElement
						? (el.selectedOptions[0]?.text ?? '')
						: '';
				const written = (['::before', '::after'] as const).flatMap((pseudo) => {
					const style = getComputedStyle(el, pseudo);
					// A string, quoted as the computed style writes it (the
					// first, where an alternative text follows it), with
					// something in it other than space.
					const said = /^"((?:[^"\\]|\\.)*)"/.exec(style.content)?.[1].trim() ?? '';
					return said && style.display !== 'none'
						? [{ text: `${pseudo} ${said}`, size: parseFloat(style.fontSize) }]
						: [];
				});
				if (!field.trim() && written.length === 0) continue;
				if (!shows(el)) continue;
				if (field.trim()) take(field.trim(), parseFloat(getComputedStyle(el).fontSize), el);
				for (const w of written) take(w.text, w.size, el);
			}
			out.met = [...met];
			return out;
		},
		{ floor: FLOOR, need: [...need] }
	);
}

async function assertFloor(page: Page, at: string, need: readonly string[] = []) {
	// Two frames: what a route draws after its data is in.
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
	);
	const drawn = await drawnText(page, need);
	expect.soft(drawn.read, `${at}: has text to read`).toBeGreaterThanOrEqual(10);
	expect
		.soft(
			drawn.small.map((s) => `${s.on} "${s.text}" at ${s.size}px`),
			`${at}: no text is drawn under ${FLOOR}px`
		)
		.toEqual([]);
	expect.soft([...drawn.met].sort(), `${at}: read the text it came for`).toEqual([...need].sort());
}

/** The tracks the play lists: one language in its two forms, so the
 *  captions menu shows its tag for the second. */
const TRACKS = [
	{ lang: 'en', label: 'English', default: true },
	{ lang: 'en', label: 'English [SDH]', default: false }
];

/** A server for the captions media fixture (see player-start.spec.ts),
 *  with the fixture's cues at any `.vtt` path. */
async function mediaServer(): Promise<{ origin: string; close: () => void }> {
	const dir = path.join(__dirname, 'fixtures', 'captions');
	const types: Record<string, string> = {
		'.m3u8': 'application/vnd.apple.mpegurl',
		'.ts': 'video/mp2t',
		'.vtt': 'text/vtt'
	};
	const server = http.createServer((req, res) => {
		const asked = path.basename(new URL(req.url ?? '/', 'http://x').pathname);
		const name = asked.endsWith('.vtt') ? 'sidecar.vtt' : asked;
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

const SIZES = [
	{ label: 'desktop', width: 1280, height: 800 },
	{ label: 'smallest', width: 960, height: 600 }
] as const;

/** Each size in English, and the smallest in Russian, whose words run
 *  longest, each in both states of the video sources' rollout switch. */
const CASES = SWITCH_STATES.flatMap(({ on, label }) => [
	...SIZES.map((size) => ({ size, locale: 'en', on, label: `${size.label}${label}` })),
	{ size: SIZES[1], locale: 'ru', on, label: `${SIZES[1].label}, ru${label}` }
]);

for (const { size, locale, on, label } of CASES) {
	test(`no text on the main pages is under the floor (${label})`, async () => {
		test.setTimeout(240_000);
		const media = await mediaServer();
		try {
			const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-type-floor-'));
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
					stream: {
						upstreamUrl: `${media.origin}/master.m3u8`,
						mediaKind: 'hls',
						subtitles: TRACKS.map((t, i) => ({ ...t, url: `${media.origin}/sub/${i}.vtt` }))
					},
					show: { match: show, episode: episodes[5] }
				});
				await routePages(page);
				await sizeViewport(page, size.width, size.height);
				const home = page.url();
				const go = async (to: string) => {
					await page.goto(new URL(to, home).href, { waitUntil: 'domcontentloaded' });
					await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
				};

				// Home, its Continue Watching card up.
				await expect(page.locator('.resume-card').first()).toBeVisible({ timeout: 30_000 });
				// Its words are in: until then the card holds a skeleton. And
				// the tag over its picture has arrived: it stays transparent
				// until the picture, or the initials in its place, are up.
				await expect(page.locator('.resume-card .resume-ep-key').first()).toBeVisible({
					timeout: 30_000
				});
				await expect(page.locator('.resume-card .resume-ep-tag').first()).toHaveCSS(
					'opacity',
					'1',
					{ timeout: 30_000 }
				);
				await assertFloor(page, 'home', ['.resume-card', '.resume-ep-key']);

				// A show's page: episodes 8 and 9 are not listed yet, 10 gives
				// its airing date.
				await go(`/anime/${show.id}`);
				const tile = (n: number) => page.locator(`li[data-ep-num="${n}"] .ep-tile`);
				await expect(tile(8)).toHaveClass(/ep-tile-recheck/, { timeout: 15_000 });
				await expect(tile(10)).toHaveClass(/ep-tile-unaired/, { timeout: 15_000 });
				// With the switch on, a tile past the catalogue's count is held:
				// its label says so, and offers to check again.
				await assertFloor(page, "a show's page", [
					'.ep-not-listed-label',
					'.ep-unaired-label',
					...(on ? ['.ep-held-again'] : [])
				]);

				await go('/search?q=fullmetal');
				await expect(page.locator('a.card-link').first()).toBeVisible({ timeout: 15_000 });
				await assertFloor(page, "a search's results", ['a.card-link']);

				await go('/settings');
				await expect(page.locator('.seg-btn').first()).toBeVisible({ timeout: 15_000 });
				if (on) await expect(page.locator('li[data-source]')).toHaveCount(3, { timeout: 15_000 });
				await assertFloor(page, 'settings', [
					'.seg-btn',
					...(on ? ['[data-testid="source-list"] li[data-source]'] : [])
				]);
				// A change, saved: the mark beside the page's title.
				await page.locator('.seg-btn:not(.active)').first().click();
				await expect(page.locator('.saved.visible')).toBeVisible({ timeout: 5_000 });
				await assertFloor(page, 'settings, a change saved', ['.saved-mark']);

				if (on) {
					// The sources' section of Diagnostics, its tables and counts.
					await go('/diagnostics');
					await expect(
						page.locator('[data-testid="sources-diagnostics"] [data-source]')
					).toHaveCount(3, { timeout: 15_000 });
					await assertFloor(page, 'diagnostics', [
						'[data-testid="sources-diagnostics"] [data-source]',
						'[data-testid="trust-row"]'
					]);
				}

				await go('/about');
				await expect(page.locator('.license-link').first()).toBeVisible({ timeout: 15_000 });
				await assertFloor(page, 'about', ['.license-link']);

				await go('/account');
				await expect(page.locator('button.btn').first()).toBeVisible({ timeout: 15_000 });
				await assertFloor(page, 'account', ['button.btn']);

				// The player, reached as a viewer does, with its controls up
				// and its strip of episode cards under it.
				await go('/');
				await playFromContinue(page, play);
				const card = (n: number) => page.locator(`li[data-ep-num="${n}"] .ep-card`);
				await expect(card(8)).toHaveClass(/ep-card-recheck/, { timeout: 30_000 });
				await expect(card(10)).toHaveClass(/ep-card-unaired/, { timeout: 15_000 });
				// The controls come up while one of them has focus: that
				// holds wherever a pointer is, which a hover of the test's
				// mouse has not always done on the runner. The time they
				// show has to be among what is read.
				const captions = page.locator('button.pc-cc').first();
				await expect(captions).toBeEnabled({ timeout: 30_000 });
				await captions.focus();
				await expect(page.locator('.player-controls')).toHaveCSS('opacity', '1', {
					timeout: 15_000
				});
				await assertFloor(page, 'the player', [
					'.ep-card-foot-row',
					'.pc-time',
					...(on ? ['.ep-card-held'] : [])
				]);
				// Its captions menu, open.
				await captions.click();
				await expect(page.locator('#pc-cc-menu')).toBeVisible({ timeout: 5_000 });
				await assertFloor(page, "the player's captions menu", [
					'.pc-cc-menu-heading',
					'.pc-cc-sdh'
				]);
			} finally {
				await stopApp(app);
			}
		} finally {
			media.close();
		}
	});
}
