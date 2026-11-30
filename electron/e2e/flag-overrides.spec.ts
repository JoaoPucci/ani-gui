/**
 * The Debug page's flag overrides, on the e2e package, whose backend
 * keeps the `flag-overrides` feature as every build but a release's
 * does (backend/src/flags/overrides.rs).
 *
 * - The panel lists every flag the launch has, each with Off, Default
 *   and On, Default checked while nothing is saved.
 * - A choice is saved for the next launch: this launch's flags stay as
 *   they are, and the panel says the change waits for the next start.
 * - The next launch has it: On turns a flag on over the test run's
 *   defaults, Off turns it off over a signed file that turned it on,
 *   and Default gives the flag back to what decided the launch.
 * - The file a saved choice lands in is the one beside the config, in
 *   the app's config directory: one written there by hand is read too.
 * - A test run reads the profile's overrides only when it asks
 *   (`ANI_GUI_TEST_FLAG_OVERRIDES=1`, the launch's `flagOverrides`):
 *   one that does not settles exactly as it would with none saved.
 *
 * The flag driven is `test_run_probe`, which gates nothing, so what is
 * asserted is what every feature reads: the flags the window was
 * opened with (`window.aniGui.flags`), and the panel's rows.
 *
 * A release's package has no panel and no override route:
 * flag-overrides-release.spec.ts, in the e2e workflow's release-shaped
 * job.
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

const FLAG = 'test_run_probe';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A profile kept across the launches of one test: its HOME and XDG
 *  directories. Removed when the test ends, and again once its last
 *  backend has had time to stop (removeAfterExit). */
function profile(): { dir: string; env: Record<string, string> } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-overrides-'));
	const env: Record<string, string> = { HOME: dir };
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

type Launched = { app: ElectronApplication; page: Page };

async function launch(
	p: { dir: string; env: Record<string, string> },
	opts: { flagOverrides?: boolean; flagsFile?: string } = {}
): Promise<Launched> {
	const app = await launchPackagedApp({ ...(process.env as Record<string, string>), ...p.env }, opts);
	return { app, page: await appWindow(app) };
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

const row = (page: Page, name: string) =>
	page.locator(`[data-testid="flag-override"][data-name="${name}"]`);

const launchFlags = (page: Page) =>
	page.evaluate(() => ({ flags: window.aniGui?.flags, origin: window.aniGui?.flagsOrigin }));

/** Open the Debug page and pick `choice` for the probe; the save is
 *  answered when the row shows it saved. */
async function choose(page: Page, choice: 'Off' | 'Default' | 'On', saved: string): Promise<void> {
	await go(page, '/diagnostics');
	const probe = row(page, FLAG);
	await probe.getByRole('radio', { name: choice, exact: true }).check();
	await expect(probe).toHaveAttribute('data-saved', saved);
}

test('the panel lists every flag of the launch with Off, Default and On', async () => {
	const p = profile();
	const { app, page } = await launch(p, { flagOverrides: true });
	try {
		await go(page, '/diagnostics');
		const panel = page.getByTestId('flag-overrides');
		await expect(panel).toBeVisible();
		const { flags } = await launchFlags(page);
		const names = await page
			.locator('[data-testid="flag-override"]')
			.evaluateAll((rows) => rows.map((r) => r.getAttribute('data-name')));
		expect(names.sort()).toEqual(Object.keys(flags ?? {}).sort());
		const probe = row(page, FLAG);
		await expect(probe.getByRole('radio')).toHaveCount(3);
		const labels = await probe.locator('label').allTextContents();
		expect(labels.map((l) => l.trim())).toEqual(['Off', 'Default', 'On']);
		await expect(probe.getByRole('radio', { name: 'Default', exact: true })).toBeChecked();
		await expect(probe).toHaveAttribute('data-origin', 'test');
		await expect(probe).toContainText('Default is off, from a test run');
		await expect(probe.getByTestId('flag-override-waiting')).toHaveCount(0);
	} finally {
		await stopApp(app);
		removeAfterExit(p.dir);
	}
});

test('On is saved for the next launch, which has the flag on, and Default gives it back', async () => {
	const p = profile();
	let { app, page } = await launch(p, { flagOverrides: true });
	try {
		await choose(page, 'On', 'true');
		await expect(row(page, FLAG).getByTestId('flag-override-waiting')).toBeVisible();
		expect((await launchFlags(page)).flags?.[FLAG]).toBe(false);
		await stopApp(app);

		({ app, page } = await launch(p, { flagOverrides: true }));
		expect(await launchFlags(page)).toMatchObject({ origin: 'test', flags: { [FLAG]: true } });
		await go(page, '/diagnostics');
		const probe = row(page, FLAG);
		await expect(probe).toHaveAttribute('data-origin', 'override');
		await expect(probe).toHaveAttribute('data-value', 'true');
		await expect(probe.getByRole('radio', { name: 'On', exact: true })).toBeChecked();
		await expect(probe.getByTestId('flag-override-waiting')).toHaveCount(0);

		await choose(page, 'Default', 'null');
		await expect(probe.getByTestId('flag-override-waiting')).toBeVisible();
		await stopApp(app);

		({ app, page } = await launch(p, { flagOverrides: true }));
		expect((await launchFlags(page)).flags?.[FLAG]).toBe(false);
		await go(page, '/diagnostics');
		await expect(row(page, FLAG)).toHaveAttribute('data-origin', 'test');
	} finally {
		await stopApp(app);
		removeAfterExit(p.dir);
	}
});

test('Off is saved for the next launch, which has the flag off over a signed file', async () => {
	const p = profile();
	const signed = writeFlagsFile(p.dir, { [FLAG]: true }, 'test-run key');
	let { app, page } = await launch(p, { flagOverrides: true, flagsFile: signed });
	try {
		expect((await launchFlags(page)).flags?.[FLAG]).toBe(true);
		await choose(page, 'Off', 'false');
		await expect(row(page, FLAG)).toContainText('Default is on, from a test run');
		await stopApp(app);

		({ app, page } = await launch(p, { flagOverrides: true, flagsFile: signed }));
		expect((await launchFlags(page)).flags?.[FLAG]).toBe(false);
		await go(page, '/diagnostics');
		const probe = row(page, FLAG);
		await expect(probe).toHaveAttribute('data-origin', 'override');
		await expect(probe.getByRole('radio', { name: 'Off', exact: true })).toBeChecked();
	} finally {
		await stopApp(app);
		removeAfterExit(p.dir);
	}
});

test('a test run that does not ask reads no override, saved or not', async () => {
	const p = profile();
	let { app, page } = await launch(p, { flagOverrides: true });
	try {
		await choose(page, 'On', 'true');
		await stopApp(app);

		({ app, page } = await launch(p));
		expect(await launchFlags(page)).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
		await go(page, '/diagnostics');
		const probe = row(page, FLAG);
		await expect(probe).toHaveAttribute('data-origin', 'test');
		await expect(probe).toHaveAttribute('data-saved', 'true');
	} finally {
		await stopApp(app);
		removeAfterExit(p.dir);
	}
});

test('the overrides file beside the config is the one a launch reads', async () => {
	const p = profile();
	const dir = path.join(p.env.XDG_CONFIG_HOME, 'ani-gui');
	fs.mkdirSync(dir, { recursive: true });
	fs.writeFileSync(
		path.join(dir, 'flag-overrides.json'),
		JSON.stringify({ overrides: { [FLAG]: true } })
	);
	const { app, page } = await launch(p, { flagOverrides: true });
	try {
		expect((await launchFlags(page)).flags?.[FLAG]).toBe(true);
		await go(page, '/diagnostics');
		await expect(row(page, FLAG)).toHaveAttribute('data-origin', 'override');
		await expect(row(page, FLAG)).toHaveAttribute('data-saved', 'true');
	} finally {
		await stopApp(app);
		removeAfterExit(p.dir);
	}
});
