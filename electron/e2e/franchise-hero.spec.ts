/**
 * The franchise page's banner is the show page's — in the packaged
 * app's own Chromium, where layout, object-fit and masks are real.
 *
 * The band at the head of /anime/<id>/franchise is drawn for the title
 * the franchise is named after. It used to be a band of its own: inset
 * in the page's gutters under the topbar, one cover address cropped to
 * fill it. The same title's own page drew the banner whole, edge to
 * edge behind the topbar and the rail. Both pages now draw one
 * component (frontend/src/lib/hero/HeroBand.svelte), and this spec
 * holds what only a real layout can show:
 *
 *   - for the same artwork, at every framing and at both window sizes,
 *     the franchise page's band and the show page's are one picture:
 *     the same box, the same image in the same box, fitted and
 *     positioned alike, over the same blurred copy, under the same
 *     fade;
 *   - the franchise page does not scroll sideways while it opens or
 *     once it has (the band arrives scaled up, as on the show page);
 *   - the masthead's poster rises onto the band's foot, its words start
 *     where the band ends, and they stay readable over the brightest
 *     image there is: under a white banner
 *     every line of the franchise masthead's text keeps the contrast
 *     WCAG asks of its size against the brightest pixel behind it;
 *   - under reduced motion the band does not arrive scaled and does
 *     not drift as the page scrolls.
 *
 * Every /api/* request is stubbed, as in show-hero.spec.ts; the image
 * route answers with a generated picture. The franchise answer is the
 * backend's recorded one (tests/fixtures/watch-order/scenarios), with
 * the artwork under test in its `hero`.
 *
 * Pre-condition: `pnpm run package:e2e` has produced `dist-e2e/linux-unpacked/`.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { appInfo, defaultSettings } from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

/** The window sizes held: a common desktop size, and the app's smallest. */
const SIZES: [number, number][] = [
	[1280, 800],
	[960, 600]
];
const FRAMINGS = ['pillar', 'top', 'contain', 'focus'] as const;

/** The title the franchise is named after, and the one its page is opened from. */
const LEAD = '10';
const OPENED = '42';

const ART = {
	poster_image: {
		large: 'https://media.kitsu.app/anime/poster_images/hero-test/large.jpg'
	},
	cover_image: {
		large: 'https://media.kitsu.app/anime/cover_images/hero-test/large.jpg',
		original: 'https://media.kitsu.app/anime/cover_images/hero-test/original.jpg'
	},
	anilist_banner: 'https://s4.anilist.co/file/anilistcdn/media/anime/banner/hero-test.jpg'
};

const show = (id: string) => ({
	id,
	slug: 'hero-test-show',
	canonical_title: 'Saga',
	titles: { en_jp: 'Saga' },
	synopsis: 'Test show used by the franchise-hero e2e suite.',
	start_date: '2010-01-01',
	end_date: null,
	episode_count: 12,
	average_rating: 70,
	subtype: 'TV',
	status: 'finished',
	age_rating: null,
	popularity_rank: null,
	...ART
});

/** The backend's recorded franchise page for the two titles, its
 *  `hero` the artwork the show's own detail carries here. */
function franchiseAnswer(): unknown {
	const file = path.resolve(
		__dirname,
		'../../tests/fixtures/watch-order/scenarios/franchise-page-banner.json'
	);
	const suite = JSON.parse(fs.readFileSync(file, 'utf8')) as {
		cases: { name: string; answer: { page: Record<string, unknown> } }[];
	};
	const found = suite.cases.find((c) => c.name.includes('fills the height with AniList'));
	if (!found) throw new Error(`no recorded franchise page in ${file}`);
	return { ...found.answer, page: { ...found.answer.page, hero: ART } };
}

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
	let c = n;
	for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
	return c >>> 0;
});
function crc32(buf: Buffer): number {
	let c = 0xffffffff;
	for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
	return (c ^ 0xffffffff) >>> 0;
}
function chunk(type: string, data: Buffer): Buffer {
	const len = Buffer.alloc(4);
	len.writeUInt32BE(data.length);
	const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
	const crc = Buffer.alloc(4);
	crc.writeUInt32BE(crc32(body));
	return Buffer.concat([len, body, crc]);
}
/** A PNG of `width` by `height`, each pixel's colour from `at`. */
function png(
	width: number,
	height: number,
	at: (x: number, y: number) => [number, number, number]
): Buffer {
	const ihdr = Buffer.alloc(13);
	ihdr.writeUInt32BE(width, 0);
	ihdr.writeUInt32BE(height, 4);
	ihdr[8] = 8; // bit depth
	ihdr[9] = 2; // truecolour RGB
	const raw = Buffer.alloc(height * (1 + width * 3));
	for (let y = 0; y < height; y++) {
		const row = y * (1 + width * 3);
		for (let x = 0; x < width; x++) {
			const [r, g, b] = at(x, y);
			raw[row + 1 + x * 3] = r;
			raw[row + 2 + x * 3] = g;
			raw[row + 3 + x * 3] = b;
		}
	}
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', ihdr),
		chunk('IDAT', zlib.deflateSync(raw)),
		chunk('IEND', Buffer.alloc(0))
	]);
}
/** A banner taller than the band's shape, as Kitsu's uploads run: a
 *  gradient both ways, so a crop or a shift shows in a screenshot. */
const GRADIENT = png(1920, 1080, (x, y) => [
	Math.round(40 + (180 * x) / 1919),
	Math.round(60 + (120 * y) / 1079),
	Math.round(200 - (150 * x) / 1919)
]);
/** The brightest banner there is. */
const WHITE = png(1900, 400, () => [255, 255, 255]);

async function launchOnce(image: Buffer, onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-franchise-hero-${process.pid}-${Date.now()}`);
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
	const franchise = franchiseAnswer();
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		if (p.startsWith('/api/image')) {
			return answer(r, { status: 200, contentType: 'image/png', body: image });
		}
		if (p.startsWith('/api/kitsu/anime/')) return j(show(p.split('/').pop() ?? ''));
		if (p === `/api/watch-order/${OPENED}/franchise`) return j(franchise);
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
		if (p === '/api/watched-at') return j({});
		return j(null);
	});
	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

async function launch(image: Buffer) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(image, (app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				if (dead) {
					await stopDeadApp(dead);
				}
			}
		}
	);
}

/** Resizes the window's content and waits for the page to see it. The
 *  app's own maximize can land after launch, so the request is repeated
 *  until the size holds (see show-hero.spec.ts). */
async function resize(app: ElectronApplication, page: Page, width: number, height: number) {
	const win = await app.browserWindow(page);
	for (let i = 0; i < 50; i++) {
		await win.evaluate(
			(w, size) => {
				if (w.isMaximized()) w.unmaximize();
				w.setContentSize(size.width, size.height);
			},
			{ width, height }
		);
		const there = await page.evaluate(
			(s) => window.innerWidth === s.width && window.innerHeight === s.height,
			{ width, height }
		);
		if (there) return;
		await page.waitForTimeout(200);
	}
	throw new Error(`the window never reached ${width}x${height}`);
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
	await expect
		.poll(() => {
			const at = new URL(page.url());
			return at.pathname + at.search;
		})
		.toBe(href);
}

/**
 * Opens `href` from the search page, as a reader would, and waits for
 * it to settle at `width` by `height`. The app's own maximize can land
 * well after launch, so the size is checked once the page has settled
 * and asked for again if it moved.
 *
 * The page keeps its scrollbar whatever its length: the show page here
 * is taller than the window and the two-title franchise page is not,
 * and a band measured beside a scrollbar is that much narrower than one
 * measured without. With it on both, the two bands are measured in the
 * same room.
 */
async function visit(
	app: ElectronApplication,
	page: Page,
	href: string,
	heading: string,
	[width, height]: [number, number],
	beforeOpening: () => Promise<void> = async () => {}
) {
	await page.evaluate(() => document.documentElement.style.setProperty('overflow-y', 'scroll'));
	await follow(page, '/search?q=saga');
	await beforeOpening();
	await follow(page, href);
	await settled(page, heading);
	for (let i = 0; i < 5; i++) {
		const there = await page.evaluate(
			(s) => window.innerWidth === s.width && window.innerHeight === s.height,
			{ width, height }
		);
		if (there) return;
		await resize(app, page, width, height);
		await settled(page, heading);
	}
	throw new Error(`the window would not stay at ${width}x${height}`);
}

function storeFraming(page: Page, framing: string) {
	return page.evaluate((f) => {
		localStorage.setItem(
			'ani-gui:hero-framing',
			JSON.stringify({ framing: f, source: 'anilist', controls: false })
		);
	}, framing);
}

/** The page has its masthead, the band its decoded image, and the
 *  band's entry has run out. */
async function settled(page: Page, heading: string) {
	await expect(page.locator(`${heading} h1`)).toHaveText('Saga', {
		timeout: 15_000
	});
	await page.waitForFunction(() => {
		const img = document.querySelector<HTMLImageElement>(
			'section.hero:not(.hero-skeleton) img.hero-img'
		);
		return Boolean(img?.complete && img.naturalWidth > 0);
	});
	await page.waitForFunction(() =>
		document.getAnimations().every(
			// Svelte scopes keyframe names with a prefix.
			(a) =>
				!(a instanceof CSSAnimation) ||
				!/(hero-(enter|in)|page-enter|franchise-enter)$/.test(a.animationName) ||
				a.playState === 'finished'
		)
	);
	await page.waitForTimeout(300);
}

/** The band as laid out and painted: every box and every property the
 *  framing is made of. */
function bandPicture(page: Page) {
	return page.evaluate(() => {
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
		const band = document.querySelector<HTMLElement>('section.hero');
		const img = document.querySelector<HTMLImageElement>('section.hero img.hero-img');
		const back = document.querySelector<HTMLImageElement>('section.hero img.hero-backdrop');
		const scrim = document.querySelector<HTMLElement>('section.hero .hero-scrim');
		const css = (el: Element | null, ...props: string[]) =>
			el
				? Object.fromEntries(props.map((p) => [p, getComputedStyle(el).getPropertyValue(p)]))
				: null;
		return {
			frame: box(document.querySelector('.hero-frame')),
			band: box(band),
			bandClasses: band ? [...band.classList].filter((c) => !c.startsWith('svelte-')).sort() : null,
			bandCss: css(band, 'mask-image', 'background-image', 'aspect-ratio', 'overflow'),
			image: box(img),
			imageSrc: img ? new URL(img.src).searchParams.get('url') : null,
			imageNatural: img ? [img.naturalWidth, img.naturalHeight] : null,
			imageCss: css(img, 'object-fit', 'object-position', 'mask-image', 'filter', 'transform'),
			backdrop: box(back),
			backdropCss: css(back, 'object-fit', 'filter', 'transform'),
			scrim: box(scrim),
			scrimCss: css(scrim, 'background-image')
		};
	});
}

/** How far the page reaches past the window's trailing edge right now,
 *  and the boxes that do. */
function overflow(page: Page) {
	return page.evaluate(() => {
		const root = document.documentElement;
		const past = [...document.querySelectorAll<HTMLElement>('body *')]
			.filter((el) => el.getBoundingClientRect().right > root.clientWidth + 0.5)
			.map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
			.slice(0, 8);
		return { over: root.scrollWidth - root.clientWidth, past };
	});
}

/** What the per-frame sampler below leaves on the window. */
type Sampled = {
	__worst: { over: number; past: string[] };
	/** Frames sampled while the band's entry animation ran. */
	__entryFrames: number;
	__sampling: boolean;
};

/** From now on, every frame: the worst sideways overflow seen, and
 *  whether the band's entry was running. */
function sampleOverflow(page: Page) {
	return page.evaluate(() => {
		const w = window as unknown as Sampled;
		w.__worst = { over: 0, past: [] };
		w.__entryFrames = 0;
		w.__sampling = true;
		const tick = () => {
			const root = document.documentElement;
			const entering = document.getAnimations().some((a) => {
				if (!(a instanceof CSSAnimation) || a.playState !== 'running') return false;
				const el = (a.effect as KeyframeEffect | null)?.target as Element | null;
				return (
					a.animationName.endsWith('detail-hero-enter') &&
					el?.classList.contains('hero') === true &&
					!el.classList.contains('hero-skeleton')
				);
			});
			if (entering) w.__entryFrames++;
			const over = root.scrollWidth - root.clientWidth;
			if (over > w.__worst.over) {
				const past = [...document.querySelectorAll<HTMLElement>('body *')]
					.filter((el) => el.getBoundingClientRect().right > root.clientWidth + 0.5)
					.map((el) => `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}`)
					.slice(0, 8);
				w.__worst = { over, past };
			}
			if (w.__sampling) requestAnimationFrame(tick);
		};
		requestAnimationFrame(tick);
	});
}

test('the franchise page draws the band the show page draws, at every framing and size', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch(GRADIENT);
	try {
		// Motion on, whatever the host prefers: the band's entry is part
		// of what is under test.
		await page.emulateMedia({ reducedMotion: 'no-preference' });
		for (const [width, height] of SIZES) {
			await resize(app, page, width, height);
			for (const framing of FRAMINGS) {
				const at = `${framing} at ${width}x${height}`;
				await storeFraming(page, framing);

				await visit(app, page, `/anime/${LEAD}`, '.masthead', [width, height]);
				const onShow = await bandPicture(page);
				if (process.env.HERO_SHOTS) {
					await page.screenshot({
						path: path.join(process.env.HERO_SHOTS, `e2e-show-${framing}-${width}x${height}.png`)
					});
				}

				await visit(app, page, `/anime/${OPENED}/franchise`, '.franchise', [width, height], () =>
					sampleOverflow(page)
				);
				const entry = await page.evaluate(() => {
					const w = window as unknown as Sampled;
					w.__sampling = false;
					return { ...w.__worst, frames: w.__entryFrames };
				});
				const onFranchise = await bandPicture(page);
				if (process.env.HERO_SHOTS) {
					await page.screenshot({
						path: path.join(
							process.env.HERO_SHOTS,
							`e2e-franchise-${framing}-${width}x${height}.png`
						)
					});
				}

				// The show page's band is a picture at all: its image is
				// drawn, in the framing stored.
				expect.soft(onShow.image, `${at}: the show page drew no image`).not.toBeNull();
				expect
					.soft(onShow.bandClasses, `${at}: the show page's framing`)
					.toEqual(framing === 'top' ? ['hero'] : [`framing-${framing}`, 'hero']);

				expect
					.soft(onFranchise, `${at}: the franchise page's band is not the show page's`)
					.toEqual(onShow);

				expect
					.soft(entry.frames, `${at}: no frame was sampled while the band entered`)
					.toBeGreaterThan(0);
				expect
					.soft(
						entry.over,
						`${at}: the franchise page scrolled sideways while it opened; past the edge: ${entry.past.join(', ')}`
					)
					.toBeLessThanOrEqual(0);
				const rest = await overflow(page);
				expect
					.soft(
						rest.over,
						`${at}: the open franchise page scrolls sideways; past the edge: ${rest.past.join(', ')}`
					)
					.toBeLessThanOrEqual(0);
			}
		}
	} finally {
		await stopApp(app);
	}
});

/** One line of masthead text, and what is behind it. */
interface Line {
	text: string;
	/** WCAG's bar for its size: 3 for large text, 4.5 otherwise. */
	needs: number;
	/** Its contrast against the brightest pixel behind it. */
	contrast: number;
}

/** The brightest pixel of the window's paint inside `rect`, as
 *  relative luminance (0 black, 1 white). */
async function brightestIn(
	app: ElectronApplication,
	page: Page,
	rect: { x: number; y: number; width: number; height: number }
): Promise<number> {
	const win = await app.browserWindow(page);
	return win.evaluate(async (w, r) => {
		const bitmap = (await w.capturePage(r)).toBitmap();
		const linear = (c: number) => {
			const v = c / 255;
			return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
		};
		let max = 0;
		// BGRA.
		for (let i = 0; i + 3 < bitmap.length; i += 4) {
			const l =
				0.2126 * linear(bitmap[i + 2]) +
				0.7152 * linear(bitmap[i + 1]) +
				0.0722 * linear(bitmap[i]);
			if (l > max) max = l;
		}
		return max;
	}, rect);
}

/**
 * Every line of text in `masthead` that sits on no fill of its own,
 * with its contrast against the brightest pixel behind it. The pixels
 * are read from the window's own paint, with the masthead's text made
 * transparent meanwhile.
 */
async function mastheadLines(
	app: ElectronApplication,
	page: Page,
	masthead: string
): Promise<Line[]> {
	const lines = await page.evaluate((sel) => {
		const root = document.querySelector<HTMLElement>(sel)!;
		const opaque = (el: Element) => {
			const s = getComputedStyle(el);
			const bg = s.backgroundColor.match(/[\d.]+/g)?.map(Number) ?? [];
			const alpha = bg.length === 4 ? bg[3] : bg.length === 3 ? 1 : 0;
			return alpha > 0 || s.backgroundImage !== 'none' || s.backdropFilter !== 'none';
		};
		// A computed colour comes back in the space it was written in
		// (the tokens are oklab); a canvas paints it as sRGB bytes.
		const ctx = document.createElement('canvas').getContext('2d', { colorSpace: 'srgb' })!;
		const rgb = (colour: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = colour;
			ctx.fillRect(0, 0, 1, 1);
			return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
		};
		const out: {
			text: string;
			needs: number;
			colour: number[];
			rect: { x: number; y: number; width: number; height: number };
		}[] = [];
		for (const el of root.querySelectorAll<HTMLElement>('*')) {
			// The element's own words, not its children's: a line of prose
			// with a link in it is measured without the link, which is
			// measured as itself.
			const own = [...el.childNodes].filter(
				(n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? '').trim() !== ''
			);
			if (own.length === 0) continue;
			const range = document.createRange();
			range.setStartBefore(own[0]);
			range.setEndAfter(own[own.length - 1]);
			const r = range.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			// A button, a chip: text on a fill of its own is not read
			// over the page or the band.
			let filled = false;
			for (let a: Element | null = el; a && a !== root; a = a.parentElement) {
				if (opaque(a)) filled = true;
			}
			if (filled) continue;
			const s = getComputedStyle(el);
			const size = parseFloat(s.fontSize);
			const bold = Number(s.fontWeight) >= 700;
			out.push({
				text: own
					.map((n) => (n.textContent ?? '').trim())
					.join(' ')
					.slice(0, 40),
				needs: size >= 24 || (bold && size >= 18.66) ? 3 : 4.5,
				colour: rgb(s.color),
				rect: {
					x: Math.max(0, Math.floor(r.left)),
					y: Math.max(0, Math.floor(r.top)),
					width: Math.ceil(r.width),
					height: Math.ceil(r.height)
				}
			});
		}
		return out;
	}, masthead);

	// Through the style objects, not a stylesheet: the renderer's policy
	// refuses styles a page did not ship with.
	await page.evaluate((sel) => {
		const w = window as unknown as { __hidden: [HTMLElement, string][] };
		w.__hidden = [];
		for (const el of document.querySelectorAll<HTMLElement>(`${sel}, ${sel} *`)) {
			w.__hidden.push([el, el.style.cssText]);
			el.style.setProperty('color', 'transparent', 'important');
			el.style.setProperty('-webkit-text-fill-color', 'transparent', 'important');
			el.style.setProperty('text-shadow', 'none', 'important');
			// A link's underline is the text's own colour, drawn inside
			// the text's box: it goes with the text.
			el.style.setProperty('text-decoration-color', 'transparent', 'important');
			el.style.setProperty('border-color', 'transparent', 'important');
		}
	}, masthead);
	await page.waitForTimeout(100);
	const measured: Line[] = [];
	for (const line of lines) {
		const brightest = await brightestIn(app, page, line.rect);
		const linear = (c: number) => {
			const v = c / 255;
			return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
		};
		const [r, g, b] = line.colour;
		const text = 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
		const [hi, lo] = text > brightest ? [text, brightest] : [brightest, text];
		measured.push({
			text: line.text,
			needs: line.needs,
			contrast: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100
		});
	}
	await page.evaluate(() => {
		const w = window as unknown as { __hidden: [HTMLElement, string][] };
		for (const [el, css] of w.__hidden) el.style.cssText = css;
		w.__hidden = [];
	});
	return measured;
}

test('the franchise page’s masthead stays readable over a white banner', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch(WHITE);
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const masthead = '.franchise .masthead';
		for (const [width, height] of SIZES) {
			await resize(app, page, width, height);
			for (const framing of FRAMINGS) {
				await storeFraming(page, framing);
				await visit(app, page, `/anime/${OPENED}/franchise`, masthead, [width, height]);
				const at = `${framing} at ${width}x${height}`;
				// The banner is on the page and it is bright, and the
				// masthead's poster does rise onto it: over a band that was
				// dark, or from a masthead clear of it, the check would hold
				// nothing. The poster, not the masthead's box: the box
				// reaches the band whatever is drawn inside it.
				const band = await page.evaluate(() => {
					const r = document.querySelector('.hero-frame')!.getBoundingClientRect();
					const poster = document
						.querySelector('.franchise .masthead .poster-frame')!
						.getBoundingClientRect();
					const text = document
						.querySelector('.franchise .masthead .masthead-text')!
						.getBoundingClientRect();
					return {
						middle: {
							x: Math.round(r.left + r.width / 2 - 20),
							y: Math.round(r.top + r.height / 2 - 10),
							width: 40,
							height: 20
						},
						bottom: r.bottom,
						posterTop: poster.top,
						textTop: text.top
					};
				});
				expect
					.soft(await brightestIn(app, page, band.middle), `${at}: the banner is not bright`)
					.toBeGreaterThan(0.5);
				expect
					.soft(band.posterTop, `${at}: the poster does not rise onto the band`)
					.toBeLessThan(band.bottom - 16);
				// The words' own box, which the tour lights up, starts where
				// the band ends.
				expect
					.soft(band.textTop, `${at}: the masthead's text reaches into the band`)
					.toBeGreaterThanOrEqual(band.bottom - 0.5);
				const lines = await mastheadLines(app, page, masthead);
				expect.soft(lines.length, `${at}: the masthead has no text to read`).toBeGreaterThan(0);
				for (const line of lines) {
					expect
						.soft(
							line.contrast,
							`${at}: “${line.text}” has ${line.contrast}:1 against the brightest pixel behind it`
						)
						.toBeGreaterThanOrEqual(line.needs);
				}
			}
		}
	} finally {
		await stopApp(app);
	}
});

test('under reduced motion the franchise page’s band neither arrives scaled nor drifts', async () => {
	test.setTimeout(120_000);
	const { app, page } = await launch(GRADIENT);
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await resize(app, page, 1280, 800);
		await storeFraming(page, 'pillar');
		await follow(page, '/search?q=saga');
		// From the click on, every frame the loaded band is on the page:
		// how far from its own size it is drawn.
		await page.evaluate(() => {
			const w = window as unknown as {
				__scales: number[];
				__watching: boolean;
			};
			w.__scales = [];
			w.__watching = true;
			const tick = () => {
				const band = document.querySelector('section.hero:not(.hero-skeleton)');
				if (band) {
					const t = getComputedStyle(band).transform;
					w.__scales.push(t === 'none' ? 1 : Number(/matrix\(([-\d.]+)/.exec(t)?.[1] ?? NaN));
				}
				if (w.__watching) requestAnimationFrame(tick);
			};
			requestAnimationFrame(tick);
		});
		await follow(page, `/anime/${OPENED}/franchise`);
		await settled(page, '.franchise');
		const scales = await page.evaluate(() => {
			const w = window as unknown as {
				__scales: number[];
				__watching: boolean;
			};
			w.__watching = false;
			return w.__scales;
		});
		expect(scales.length, 'no frame was sampled with the band on the page').toBeGreaterThan(0);
		expect(
			[...new Set(scales)],
			'the band was drawn at another size while the page opened'
		).toEqual([1]);

		const image = () =>
			page.evaluate(
				() => document.querySelector<HTMLElement>('section.hero img.hero-img')!.style.transform
			);
		const before = await image();
		// Two titles do not fill the window: give the page room to scroll.
		await page.evaluate(() => {
			document.body.style.setProperty('min-block-size', '200vh');
			window.scrollTo(0, 200);
		});
		await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
		await page.waitForTimeout(300);
		expect(await image(), 'the image drifted with the scroll').toBe(before);
		// Chromium writes the offsets back with their units.
		expect(before).toMatch(/^translate3d\(0(px)?, 0px, 0(px)?\)/);
	} finally {
		await stopApp(app);
	}
});
