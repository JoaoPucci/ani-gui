/**
 * The packaged app draws its text in the faces it ships, whatever the
 * machine has installed.
 *
 * The type tokens name a display face (Fraunces), a body face (Inter)
 * and a mono face (IBM Plex Mono). They used to be names only: each
 * machine drew whatever it had under them or further down the fallback
 * chain — Noto Serif, Noto Sans and DejaVu Sans Mono on one Linux
 * desktop, DejaVu on CI's runners, Cambria, Segoe UI and Consolas on
 * Windows — so a layout that fitted on one machine broke on another,
 * and nobody saw the faces the design was drawn in. The splash named the
 * same faces and fell back the same way.
 *
 * Here the app is launched in each language it ships, once with this
 * machine's fonts and once with a fontconfig of DejaVu alone (what CI's
 * runner has). On Home — the banner's title in the display face, its
 * text and the rows in the body face, the eyebrows and the rail in the
 * mono face — every visible element of text set in one of the three is
 * asked, through DevTools (CSS.getPlatformFontsForNode), which fonts
 * drew its glyphs. Each must be drawn by the face the app ships under
 * that name, and by nothing else where its text is letters, digits and
 * plain punctuation of the Latin or Cyrillic script. The splash, held
 * up by a first page that never says it rendered (as splash-stuck.spec
 * holds it), is asked the same for its version, its title, its stalled
 * line and its buttons.
 *
 * Deliberately not covered: Russian text in the display face. Fraunces
 * has no Cyrillic, so those glyphs are drawn by the next face in the
 * chain that has them, which is the machine's (Noto Serif here, DejaVu
 * Serif on the runner, Cambria on Windows). An element of the display
 * face whose text holds Cyrillic is left out of the check and listed in
 * the test's annotations, so a green run does not read as Russian
 * titles drawn in the app's own face. Text outside those scripts (a
 * symbol a face lacks) is checked only for the shipped face drawing
 * part of it. Inputs' own text is drawn in their shadow tree and is not
 * read.
 */
import { type CDPSession, type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import { execFileSync } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, topRated, trending } from './fixtures/kitsu';
import {
	appWindow,
	launchPackagedApp,
	packagedBinary,
	removeAfterExit,
	splashWindow,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

const FRONTEND = path.join(__dirname, '..', '..', 'frontend');
const LOCALES = (
	JSON.parse(fs.readFileSync(path.join(FRONTEND, 'project.inlang', 'settings.json'), 'utf8')) as {
		locales: string[];
	}
).locales;
const DEJAVU = '/usr/share/fonts/truetype/dejavu';

/** The faces the app ships, by the family name the styles ask for. */
const SHIPPED = ['Fraunces', 'Inter', 'IBM Plex Mono'] as const;
/** What a shipped face is reported as, by the family the styles ask for:
 *  the face's own name, which for the variable Inter is "Inter
 *  Variable". */
const DRAWN_AS: Record<(typeof SHIPPED)[number], RegExp> = {
	Fraunces: /^Fraunces/,
	Inter: /^Inter/,
	'IBM Plex Mono': /^IBM Plex Mono/
};
/** Text every shipped face covers: Latin and Cyrillic letters, digits,
 *  spaces and plain punctuation. */
const PLAIN = /^[\p{Script=Latin}\p{Script=Cyrillic}\p{Nd}\s.,:;!?'"()\-–—…/&%+#]*$/u;
const CYRILLIC = /\p{Script=Cyrillic}/u;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
	expect(LOCALES.length).toBeGreaterThanOrEqual(4);
	expect(existsSync(DEJAVU), `the DejaVu fonts are at ${DEJAVU}`).toBe(true);
});

/** A fontconfig of DejaVu alone, written into `dir`. */
function dejavuOnly(dir: string): string {
	const conf = path.join(dir, 'fonts.conf');
	fs.writeFileSync(
		conf,
		[
			'<?xml version="1.0"?>',
			'<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
			'<fontconfig>',
			`<dir>${DEJAVU}</dir>`,
			`<cachedir>${path.join(dir, 'fontconfig')}</cachedir>`,
			'<alias><family>serif</family><prefer><family>DejaVu Serif</family></prefer></alias>',
			'<alias><family>sans-serif</family><prefer><family>DejaVu Sans</family></prefer></alias>',
			'<alias><family>monospace</family><prefer><family>DejaVu Sans Mono</family></prefer></alias>',
			'</fontconfig>',
			''
		].join('\n')
	);
	return conf;
}

interface Drawn {
	text: string;
	family: string;
	fonts: { name: string; shipped: boolean; glyphs: number }[];
}

/** Every visible element with text of its own, the family its style
 *  asks for first, and the fonts that drew its glyphs. */
async function drawn(page: Page, cdp: CDPSession, scope: string): Promise<Drawn[]> {
	await page.evaluate(() => document.fonts.ready.then(() => undefined));
	await cdp.send('DOM.enable');
	await cdp.send('CSS.enable');
	await page.evaluate((sel) => {
		let i = 0;
		for (const el of Array.from(document.querySelectorAll(sel))) {
			if (el.closest('svg')) continue;
			const own = Array.from(el.childNodes).some(
				(c) => c.nodeType === Node.TEXT_NODE && (c.textContent ?? '').trim().length > 0
			);
			if (!own || !(el as HTMLElement).checkVisibility?.({ visibilityProperty: true })) continue;
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0) continue;
			el.setAttribute('data-faces-read', String(i++));
		}
	}, scope);
	const { root } = await cdp.send('DOM.getDocument', { depth: 0 });
	const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
		nodeId: root.nodeId,
		selector: '[data-faces-read]'
	});
	const out: Drawn[] = [];
	for (const nodeId of nodeIds) {
		const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId });
		const { computedStyle } = await cdp.send('CSS.getComputedStyleForNode', { nodeId });
		const family = (computedStyle.find((p) => p.name === 'font-family')?.value ?? '')
			.split(',')[0]
			.trim()
			.replace(/^['"]|['"]$/g, '');
		const { outerHTML } = await cdp.send('DOM.getOuterHTML', { nodeId });
		// The element's own text: its children's markup dropped.
		const text = outerHTML
			.replace(/^<[^>]+>|<\/[^>]+>$/g, '')
			.replace(/<([a-z0-9-]+)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
			.replace(/<[^>]+>/g, ' ')
			.replace(/&amp;/g, '&')
			.replace(/&nbsp;/g, ' ')
			.replace(/\s+/g, ' ')
			.trim();
		out.push({
			text,
			family,
			fonts: fonts.map((f) => ({ name: f.familyName, shipped: f.isCustomFont, glyphs: f.glyphCount }))
		});
	}
	await page.evaluate(() => {
		for (const el of Array.from(document.querySelectorAll('[data-faces-read]'))) {
			el.removeAttribute('data-faces-read');
		}
	});
	return out;
}

/** Holds every element read to the faces the app ships; answers how many
 *  elements of each shipped family were checked. */
function expectShippedFaces(read: Drawn[], at: string): Record<string, number> {
	const checked: Record<string, number> = Object.fromEntries(SHIPPED.map((f) => [f, 0]));
	const skipped: string[] = [];
	for (const el of read) {
		const family = SHIPPED.find((f) => f === el.family);
		if (!family || el.fonts.length === 0) continue;
		if (family === 'Fraunces' && CYRILLIC.test(el.text)) {
			skipped.push(`${el.text} [${el.fonts.map((f) => f.name).join(' + ')}]`);
			continue;
		}
		checked[family] += 1;
		const where = `${at}: "${el.text}" in ${family}, drawn by ${JSON.stringify(el.fonts)}`;
		const own = el.fonts.filter((f) => f.shipped && DRAWN_AS[family].test(f.name));
		expect.soft(own.length, `${where}: the shipped ${family} draws it`).toBeGreaterThan(0);
		if (PLAIN.test(el.text)) {
			expect
				.soft(
					el.fonts.filter((f) => !own.includes(f)).map((f) => f.name),
					`${where}: nothing else draws it`
				)
				.toEqual([]);
		}
	}
	if (skipped.length) {
		test.info().annotations.push({
			type: 'not covered: Cyrillic in the display face',
			description: `${at}: ${skipped.join(' | ')}`
		});
	}
	return checked;
}

async function launchHome(locale: string, dejavu: boolean, onLaunch: (a: ElectronApplication) => void) {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-bundled-faces-'));
	const config = path.join(tmp, 'config');
	fs.mkdirSync(path.join(config, 'ani-gui'), { recursive: true });
	fs.writeFileSync(path.join(config, 'ani-gui', 'config.toml'), `locale = "${locale}"\n`);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		XDG_STATE_HOME: path.join(tmp, 'state'),
		XDG_CONFIG_HOME: config,
		XDG_CACHE_HOME: path.join(tmp, 'cache'),
		XDG_DATA_HOME: path.join(tmp, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
	if (dejavu) env.FONTCONFIG_FILE = dejavuOnly(tmp);
	const app = await launchPackagedApp(env, { profile: tmp });
	onLaunch(app);
	const page = await appWindow(app);
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, locale });
		if (p === '/api/home/hero') return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j(topRated);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/availability/batch') {
			const { kitsu_ids } = r.request().postDataJSON() as { kitsu_ids: string[] };
			return j({
				cached: Object.fromEntries(kitsu_ids.map((id) => [id, true])),
				playable_episode_counts: {}
			});
		}
		if (p === '/api/availability/warm') return answer(r, { status: 202 });
		if (p === '/api/update-check') return answer(r, { status: 204 });
		return j(null);
	});
	const home = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

for (const locale of LOCALES) {
	for (const dejavu of [false, true]) {
		const fonts = dejavu ? 'DejaVu alone' : "the machine's fonts";
		test(`Home is drawn in the faces the app ships (${locale}, ${fonts})`, async () => {
			test.setTimeout(120_000);
			let pending: ElectronApplication | null = null;
			const { app, page } = await withColdLaunchRetry(
				async () => {
					const launched = await launchHome(locale, dejavu, (a) => (pending = a));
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
				// The banner's title, in the display face, is the page drawn.
				await expect(page.locator('h1, h2').first()).toBeVisible({ timeout: 30_000 });
				await expect
					.poll(() => page.evaluate(() => document.querySelectorAll('a[href^="/anime/"]').length), {
						timeout: 30_000
					})
					.toBeGreaterThan(0);
				const cdp = await page.context().newCDPSession(page);
				const checked = expectShippedFaces(
					await drawn(page, cdp, 'body *'),
					`Home, ${locale}, ${fonts}`
				);
				// Each face had text to check: a page drawn without one proves
				// nothing about it.
				for (const family of SHIPPED) {
					expect(checked[family], `Home, ${locale}: text set in ${family} was read`).toBeGreaterThan(0);
				}
			} finally {
				await stopApp(app);
			}
		});
	}
}

const copies = path.join(path.dirname(path.dirname(packagedBinary)), 'e2e-bundled-faces');

test.afterAll(() => {
	fs.rmSync(copies, { recursive: true, force: true });
});

/** A copy of the packaged tree whose first page never says it rendered
 *  (fixtures/first-page/never), so the splash stays up and stalls. Hard
 *  links, as splash-stuck.spec makes them. */
function packagedNeverRendering(name: string): string {
	const root = path.join(copies, name);
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(copies, { recursive: true });
	execFileSync('cp', ['-al', path.dirname(packagedBinary), root]);
	const build = path.join(root, 'resources', 'frontend', 'build');
	fs.rmSync(build, { recursive: true, force: true });
	fs.cpSync(path.join(__dirname, 'fixtures', 'first-page', 'never'), build, { recursive: true });
	return path.join(root, path.basename(packagedBinary));
}

for (const locale of LOCALES) {
	test(`the splash is drawn in the faces the app ships (${locale}, DejaVu alone)`, async () => {
		test.setTimeout(90_000);
		const binary = packagedNeverRendering(`never-${locale}`);
		const tmp = path.join(os.tmpdir(), `ani-gui-bundled-faces-splash-${process.pid}-${Date.now()}`);
		const config = path.join(tmp, 'config');
		fs.mkdirSync(path.join(config, 'ani-gui'), { recursive: true });
		fs.writeFileSync(path.join(config, 'ani-gui', 'config.toml'), `locale = "${locale}"\n`);
		fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });
		const env = {
			...process.env,
			HOME: path.join(tmp, 'home'),
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: config,
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			FONTCONFIG_FILE: dejavuOnly(tmp)
		};
		let app: ElectronApplication;
		try {
			app = await launchPackagedApp(env, { binary });
		} catch (err) {
			removeAfterExit(tmp);
			throw err;
		}
		try {
			const splash = await splashWindow(app);
			// Stalled: the line under the rail and the buttons are drawn too.
			await expect(splash.locator('.actions')).toBeVisible({ timeout: 30_000 });
			await expect(splash.locator('.actions')).toHaveCSS('opacity', '1');
			const cdp = await splash.context().newCDPSession(splash);
			const read = await drawn(splash, cdp, 'body *');
			const checked = expectShippedFaces(read, `the splash, ${locale}`);
			expect(checked['Fraunces'], `the splash, ${locale}: its title was read`).toBeGreaterThan(0);
			expect(
				checked['IBM Plex Mono'],
				`the splash, ${locale}: its version, line and buttons were read`
			).toBeGreaterThanOrEqual(3);
		} finally {
			await stopApp(app);
			removeAfterExit(tmp);
		}
	});
}
