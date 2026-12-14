/**
 * Settings' "Streaming sources" list and Diagnostics' section, in the
 * packaged app, in each state of the video sources' rollout switch.
 *
 * With the switch off, neither page has the section, and nothing asks
 * the sources' routes. With it on, the list draws every source the
 * backend lists; a switch is written to the profile's config.toml and
 * the list read again; once one source is left on, its switch is
 * locked, a press on it says why and writes nothing; and Diagnostics
 * draws a block for every source, the one switched off said so.
 *
 * Nothing is stubbed: the backend answers every route from the scratch
 * profile, and a test launch lets it reach no host. No "Check now" is
 * pressed, so no source's site is asked. The sources are told apart by
 * their place in the list, never by name. The switch is read from a
 * flags file, as on a real launch: signed by the test-run key to turn
 * it on, none to leave it off.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, removeAfterExit, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

interface Launched {
	app: ElectronApplication;
	page: Page;
	config: string;
	/** Every request the window made to the sources' routes. */
	asked: string[];
}

async function launch(on: boolean): Promise<Launched> {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-sources-'));
	const flagsFile = on ? writeFlagsFile(dir, { video_sources: true }, 'test-run key') : undefined;
	const app = await launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			HOME: dir,
			XDG_STATE_HOME: path.join(dir, 'state'),
			XDG_CONFIG_HOME: path.join(dir, 'config'),
			XDG_CACHE_HOME: path.join(dir, 'cache'),
			XDG_DATA_HOME: path.join(dir, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: dir, ...(flagsFile ? { flagsFile } : {}) }
	);
	const page = await appWindow(app);
	const asked: string[] = [];
	page.on('request', (req) => {
		const p = new URL(req.url()).pathname;
		if (p.startsWith('/api/sources')) asked.push(`${req.method()} ${p}`);
	});
	return { app, page, config: path.join(dir, 'config', 'ani-gui', 'config.toml'), asked };
}

async function stop({ app, config }: Launched): Promise<void> {
	await stopApp(app);
	removeAfterExit(path.dirname(path.dirname(path.dirname(config))));
}

/** Navigate inside the app, as a link press does. */
async function go(page: Page, href: string): Promise<void> {
	await page.evaluate((to) => {
		const a = document.createElement('a');
		a.href = to;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
	await expect.poll(() => new URL(page.url()).pathname).toBe(href);
}

const list = (page: Page) => page.locator('[data-testid="source-list"]');
const rows = (page: Page) => list(page).locator('li[data-source]');
const switchAt = (page: Page, i: number) => rows(page).nth(i).locator('input[type="checkbox"]');
const pressSwitch = (page: Page, i: number) => rows(page).nth(i).locator('label.switch').click();

/** The ids the list draws, in its order. */
async function ids(page: Page): Promise<string[]> {
	return rows(page).evaluateAll((els) => els.map((el) => el.getAttribute('data-source') ?? ''));
}

/** The labels config.toml lists as switched off. */
function storedOff(config: string): string[] {
	const text = existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
	// The array is written on one line or across several.
	const list = /^sources_off\s*=\s*\[([^\]]*)\]/m.exec(text);
	return list ? [...list[1].matchAll(/"([^"]+)"/g)].map((m) => m[1]) : [];
}

test('with the rollout switch off, neither page has the section, and nothing asks the sources', async () => {
	test.setTimeout(120_000);
	const launched = await launch(false);
	const { page } = launched;
	try {
		await go(page, '/settings');
		await expect(page.locator('.section-eyebrow').first()).toBeVisible({ timeout: 30_000 });
		await go(page, '/diagnostics');
		await expect(page.locator('h1')).toBeVisible();
		await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
		await go(page, '/settings');
		await expect(page.locator('.section-eyebrow').first()).toBeVisible();
		await expect(list(page)).toHaveCount(0);
		await go(page, '/diagnostics');
		await expect(page.locator('[data-testid="sources-diagnostics"]')).toHaveCount(0);
		expect(launched.asked).toEqual([]);
	} finally {
		await stop(launched);
	}
});

test('with it on, the list saves its switches and locks the last one on, and Diagnostics shows every source', async () => {
	test.setTimeout(180_000);
	const launched = await launch(true);
	const { page, config } = launched;
	try {
		await go(page, '/settings');
		await expect(rows(page)).toHaveCount(3, { timeout: 30_000 });
		const order = await ids(page);
		for (let i = 0; i < 3; i += 1) await expect(switchAt(page, i)).toBeChecked();

		// The second switched off: written, and the list read again.
		await pressSwitch(page, 1);
		await expect.poll(() => storedOff(config)).toEqual([order[1]]);
		await expect(switchAt(page, 1)).not.toBeChecked();

		// The first too: the last one on is locked.
		await pressSwitch(page, 0);
		await expect.poll(() => storedOff(config)).toEqual([order[1], order[0]]);
		const last = switchAt(page, 2);
		await expect(last).toHaveAttribute('aria-disabled', 'true');
		await expect(page.locator('#source-lock-line')).toBeVisible();

		// A press on it writes nothing and says why.
		// Playwright holds back a press on a control marked disabled, so
		// the pointer presses where the switch is drawn, as a viewer's does.
		const locked = rows(page).nth(2).locator('label.switch');
		await locked.scrollIntoViewIfNeeded();
		const box = await locked.boundingBox();
		if (!box) throw new Error('the locked switch is not drawn');
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		await expect(page.locator('#source-lock-line')).toHaveClass(/lock-nudged/);
		await expect(last).toBeChecked();
		expect(storedOff(config)).toEqual([order[1], order[0]]);

		await go(page, '/diagnostics');
		const blocks = page.locator('[data-testid="sources-diagnostics"] [data-source]');
		await expect(blocks).toHaveCount(3, { timeout: 30_000 });
		expect(
			await blocks.evaluateAll((els) => els.map((el) => el.getAttribute('data-source')))
		).toEqual(order);
		await expect(blocks.nth(2).locator('[data-testid="trust-row"]').first()).toBeVisible();
		expect(launched.asked.every((a) => !a.startsWith('POST /api/sources/check'))).toBe(true);
	} finally {
		await stop(launched);
	}
});
