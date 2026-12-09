/**
 * A link followed as soon as the launch helper hands a spec its page
 * moves within the app's document: the helper hands it over only once
 * the app's router is listening for link clicks.
 *
 * SvelteKit's client starts its router only after the first navigation
 * of a document has finished (its `start()` awaits that navigation,
 * then adds its click listener). A link clicked before then is the
 * browser's to follow, and it loads the page from scratch, replacing
 * the document and everything a spec had put in it. A document is
 * loaded from scratch when the app opens its window, and when a spec
 * remounts the page (a `goto`), reloads it or goes back to it from
 * another document. `goto` resolves at the load event or at
 * DOMContentLoaded, both of which can come before the router starts,
 * and a spec that followed a link at once lost its document on a slow
 * runner (franchise-hero.spec.ts's band, whose frame record vanished
 * with the window it was kept on).
 *
 * Each case follows a link the moment the helper allows, with a marker
 * set on the window in the same task, and checks that the marker is
 * still there once the link's page is up.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-router-'));
	const app = await launchPackagedApp(
		{
			...process.env,
			HOME: profile,
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile }
	);
	return { app, page: await appWindow(app) };
}

/** The app's own origin: a link built on it means the same page in the
 *  document the spec was handed, whatever that document's URL is. */
const APP = 'app://localhost/';

/** Follows a link to `to` at once, marking the window in the same task,
 *  and answers whether the marked window is the one the link's page
 *  came up in. */
async function followKeepsDocument(page: Page, to: string): Promise<boolean> {
	await page.evaluate((href) => {
		(window as unknown as { __routerProbe?: boolean }).__routerProbe = true;
		const a = document.createElement('a');
		a.href = href;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, new URL(to, APP).href);
	await expect.poll(() => new URL(page.url()).pathname, { timeout: 15_000 }).toBe(to);
	// The poll can see the new URL before a load from scratch has put
	// up its document; the settings page's heading is the new page's.
	await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
	return page.evaluate(() => (window as unknown as { __routerProbe?: boolean }).__routerProbe === true);
}

test('a link followed as soon as the app window is handed over stays in its document', async () => {
	const { app, page } = await launch();
	try {
		expect(await followKeepsDocument(page, '/settings'), 'the document was replaced').toBe(true);
	} finally {
		await stopApp(app);
	}
});

test('a link followed as soon as a goto resolves stays in its document', async () => {
	const { app, page } = await launch();
	try {
		await page.waitForURL((u) => u.protocol === 'app:');
		const home = page.url();
		await page.goto('about:blank');
		await page.goto(home, { waitUntil: 'domcontentloaded' });
		expect(await followKeepsDocument(page, '/settings'), 'the document was replaced').toBe(true);
	} finally {
		await stopApp(app);
	}
});

test('a link followed as soon as a reload resolves stays in its document', async () => {
	const { app, page } = await launch();
	try {
		await page.waitForURL((u) => u.protocol === 'app:');
		await page.reload({ waitUntil: 'domcontentloaded' });
		expect(await followKeepsDocument(page, '/settings'), 'the document was replaced').toBe(true);
	} finally {
		await stopApp(app);
	}
});

test('a link followed as soon as a back to the app from another document resolves stays in its document', async () => {
	const { app, page } = await launch();
	try {
		await page.waitForURL((u) => u.protocol === 'app:');
		await page.goto('about:blank');
		await page.goBack({ waitUntil: 'domcontentloaded' });
		expect(await followKeepsDocument(page, '/settings'), 'the document was replaced').toBe(true);
	} finally {
		await stopApp(app);
	}
});
