/**
 * The direct route's order end to end, on the packaged app, in each
 * state.
 *
 * `direct_route_first` (backend/src/direct_route) asks the video hosts
 * behind hianime for a show by its MyAnimeList id, before hianime, for
 * every show placed on that route. What the launch walks is read where
 * the Debug page reads it: `GET /api/diagnostics/stream-route`, which
 * the real backend answers under the flags the launch decided — the
 * flag's value and where it came from, the providers in the order a
 * placed show asks them, and the counts of who answered. Off, the order
 * is hianime alone, as before the flag existed. On, the video hosts
 * come first. No play is made: a test run reaches no provider, and the
 * route's walks over a placed show are the backend's own tests.
 *
 * Off is the default and every unverified file's answer: no file named,
 * and a file turning it on that nobody signed. On is a file signed by
 * the test-run key, which only a test-run build trusts.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings } from '../fixtures/kitsu';
import { writeFlagsFile, type Signer } from '../flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from '../launch';
import { answer } from '../stubs';

const FLAG = 'direct_route_first';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A scratch profile for one launch: its HOME and XDG directories. */
function scratchProfile(): { dir: string; env: Record<string, string> } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-direct-route-'));
	const env: Record<string, string> = { HOME: dir, ANI_GUI_UNATTENDED: '1' };
	for (const [name, sub] of [
		['XDG_CONFIG_HOME', 'config'],
		['XDG_CACHE_HOME', 'cache'],
		['XDG_STATE_HOME', 'state'],
		['XDG_DATA_HOME', 'data']
	] as const) {
		env[name] = path.join(dir, sub);
	}
	return { dir, env };
}

/** Stub every API read the Debug page makes except the stream route,
 *  which the real backend answers. */
async function stubDebug(page: Page): Promise<void> {
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/diagnostics/stream-route') return r.continue();
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		if (p === '/api/kitsu/trending-anilist') return j([]);
		if (p === '/api/kitsu/top-rated') return j([]);
		if (p === '/api/availability/batch') return j({ cached: {} });
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p === '/api/watched-at') return j({});
		return j(null);
	});
}

type Seen = {
	flags: unknown;
	on: string | null;
	origin: string | null;
	order: string | null;
};

/** Launch with the flags file `file` returns (or none), then read the
 *  stream route on the Debug page. */
async function launchWith(file: (dir: string) => string | null): Promise<Seen> {
	const { dir, env } = scratchProfile();
	const named = file(dir);
	const app = await launchPackagedApp(
		{ ...(process.env as Record<string, string>), ...env },
		{ profile: dir, ...(named === null ? {} : { flagsFile: named }) }
	);
	try {
		const page = await appWindow(app);
		await stubDebug(page);
		const home = page.url();
		await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
		await page.goto('about:blank');
		await page.goto(home, { waitUntil: 'domcontentloaded' });
		const flags = await page.evaluate(() => window.aniGui?.flags);
		await page.locator('a[href$="/diagnostics"]').first().click();
		const route = page.getByTestId('stream-route');
		const flag = route.getByTestId('stream-route-flag');
		await expect(flag).toBeVisible({ timeout: 15_000 });
		return {
			flags,
			on: await flag.getAttribute('data-on'),
			origin: await flag.getAttribute('data-origin'),
			order: await route.getByTestId('stream-route-order').getAttribute('data-order')
		};
	} finally {
		await stopApp(app);
	}
}

const turnOn = (signer: Signer) => (dir: string) => writeFlagsFile(dir, { [FLAG]: true }, signer);

test('direct_route_first off: no flags file named, the default', async () => {
	expect(await launchWith(() => null)).toMatchObject({
		flags: { [FLAG]: false },
		on: 'false',
		origin: 'test',
		order: 'hianime'
	});
});

test('direct_route_first off: a file turns it on, but nobody signed it', async () => {
	expect(await launchWith(turnOn('unsigned'))).toMatchObject({
		flags: { [FLAG]: false },
		on: 'false',
		origin: 'test',
		order: 'hianime'
	});
});

test('direct_route_first on: a file turns it on, signed by the test-run key', async () => {
	expect(await launchWith(turnOn('test-run key'))).toMatchObject({
		flags: { [FLAG]: true },
		on: 'true',
		origin: 'test',
		order: 'megaplay,hianime'
	});
});
