/**
 * A release's package has no Debug page flag overrides: its backend is
 * built without the `flag-overrides` feature (`build:backend:linux`
 * passes --no-default-features), so it serves no override route, the
 * Debug page shows no panel, and an overrides file beside the config,
 * where a build with them keeps them (flag-overrides.spec.ts holds that
 * one is read from there), turns nothing on, even in a test run that
 * asks. The rest of the page is there.
 *
 * It runs on the release-shaped package `pnpm run dist` makes, in the
 * e2e workflow's release-shaped job, which names it with
 * ANI_GUI_E2E_RELEASE_PACKAGE (the unpacked tree's launcher). Without
 * that variable — the e2e job, whose package keeps the overrides — the
 * spec is skipped, and says so; with it, a missing package fails.
 * flag-overrides.spec.ts drives the panel on the e2e package.
 */
import type { Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, stopApp } from './launch';

const RELEASE = process.env.ANI_GUI_E2E_RELEASE_PACKAGE;

test.skip(!RELEASE, 'runs on the release-shaped package, in the e2e workflow\'s release-shaped job');

test.beforeAll(() => {
	if (RELEASE && !existsSync(RELEASE)) {
		throw new Error(`prereq missing: ${RELEASE}\nrun: cd electron && pnpm run dist`);
	}
});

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

test('the Debug page has no flag overrides panel, and the backend no override route', async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-release-'));
	const env: Record<string, string> = { HOME: dir };
	for (const [name, sub] of [
		['XDG_CONFIG_HOME', 'config'],
		['XDG_CACHE_HOME', 'cache'],
		['XDG_STATE_HOME', 'state'],
		['XDG_DATA_HOME', 'data']
	] as const) {
		env[name] = path.join(dir, sub);
	}
	const config = path.join(env.XDG_CONFIG_HOME, 'ani-gui');
	fs.mkdirSync(config, { recursive: true });
	fs.writeFileSync(
		path.join(config, 'flag-overrides.json'),
		JSON.stringify({ overrides: { hero_airing_first: true, direct_route_first: true } })
	);
	const app = await launchPackagedApp(
		{ ...(process.env as Record<string, string>), ...env },
		{ binary: RELEASE, profile: dir, flagOverrides: true }
	);
	try {
		const page = await appWindow(app);
		const flags = (await page.evaluate(() => window.aniGui?.flags)) ?? {};
		expect(Object.keys(flags)).toContain('hero_airing_first');
		for (const [name, on] of Object.entries(flags)) expect(on, name).toBe(false);
		const asked = page.waitForResponse((r) => new URL(r.url()).pathname === '/api/flags/overrides');
		await go(page, '/diagnostics');
		expect((await asked).status()).toBe(404);
		await expect(page.getByTestId('hero-walk')).toBeVisible();
		await expect(page.getByTestId('tip-keys')).toBeVisible();
		await expect(page.getByTestId('flag-overrides')).toHaveCount(0);

		const { apiBase, secret } = await page.evaluate(() => ({
			apiBase: window.aniGui?.apiBase,
			secret: window.aniGui?.internalSecret
		}));
		const name = Object.keys(flags)[0];
		const put = await fetch(`${apiBase}/api/flags/overrides/${name}`, {
			method: 'PUT',
			headers: { 'x-ani-gui-internal-secret': secret ?? '', 'content-type': 'application/json' },
			body: JSON.stringify({ value: true })
		});
		expect(put.status).toBe(404);
	} finally {
		await stopApp(app);
	}
});
