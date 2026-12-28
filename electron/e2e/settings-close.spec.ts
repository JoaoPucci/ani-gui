/**
 * A setting changed just before the window is closed is saved, though
 * its write had not gone yet: a value typed in Settings, whose write
 * waits 300 ms after the last keystroke; the player's Auto-play switch;
 * the primary tracker picked on the account page.
 *
 * Closing the window ends the page, and the quit that follows stops
 * the backend. The window's close is held while the page sends what it
 * has not sent and its writes land (electron/lib/settings-flush.cjs).
 * The Auto-play switch and the primary tracker write outside the
 * Settings page, through the same chain of settings writes
 * (`saveField` in $lib/settings/field-writes, onto
 * $lib/settings/write-chain), and so are held the same way. Each case
 * changes the setting and closes the window in the same turn of the
 * page, through the titlebar's close, then reads the profile's
 * config.toml once the app has exited.
 *
 * The settings are the backend's own: it writes the scratch profile's
 * config.toml, and a test launch lets it reach no host. To reach the
 * player, the Continue card's play is the backend's replay of a row the
 * spec seeds (real-play.ts); for the account page, the main process is
 * told the keyring holds a sign-in to both trackers.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { appWindow, launchPackagedApp, packagedBinary, removeAfterExit, stopApp } from './launch';
import { clipServer, playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The image cache cap config.toml holds, or null. */
function storedCap(config: string): number | null {
	const text = existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
	const found = /^image_cache_cap_mb\s*=\s*(\d+)/m.exec(text);
	return found ? Number(found[1]) : null;
}

/** Launches the app on `dir`, which is read after the app exits and so
 *  is kept then; each spec removes it in its own teardown. */
function launchOn(dir: string): Promise<ElectronApplication> {
	return launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			HOME: dir,
			XDG_STATE_HOME: path.join(dir, 'state'),
			XDG_CONFIG_HOME: path.join(dir, 'config'),
			XDG_CACHE_HOME: path.join(dir, 'cache'),
			XDG_DATA_HOME: path.join(dir, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: dir, keepProfile: true }
	).catch((err: unknown) => {
		// A launch that never starts leaves the profile to remove here.
		removeAfterExit(dir);
		throw err;
	});
}

test('a value typed just before the window closes is saved', async () => {
	test.setTimeout(120_000);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-settings-close-'));
	const config = path.join(dir, 'config', 'ani-gui', 'config.toml');
	const app = await launchOn(dir);
	try {
		const page = await appWindow(app);
		await page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/settings';
			document.body.appendChild(a);
			a.click();
			a.remove();
		});
		const cap = page.locator('input[aria-label="Image cache cap, megabytes"]');
		await expect(cap).toBeVisible({ timeout: 30_000 });
		expect(await cap.inputValue()).not.toBe('750');
		const exited = new Promise<void>((resolve) => {
			if (app.process().exitCode !== null) resolve();
			else app.process().once('exit', () => resolve());
		});
		let closedAt = 0;
		page.once('close', () => (closedAt = Date.now()));
		const askedAt = Date.now();
		// Typed and closed in one turn of the page: well inside the
		// 300 ms the write would otherwise wait.
		await cap.evaluate((input: HTMLInputElement) => {
			input.value = '750';
			input.dispatchEvent(new Event('input', { bubbles: true }));
			(
				window as unknown as { aniGui?: { windowControls?: { close(): void } } }
			).aniGui?.windowControls?.close();
		});
		await exited;
		expect(storedCap(config)).toBe(750);
		// Let go on the renderer's answer to its ask, not after the bound
		// (SETTINGS_FLUSH_MS, 3 s, in main.js): main matched the answer's
		// number to the ask's. A slow runner gets the 2 s itself, and the
		// second left below the bound keeps the two apart.
		expect(closedAt).toBeGreaterThan(0);
		expect(
			closedAt - askedAt,
			"the window closed this late: the renderer's answer did not let it go, or the runner was this slow"
		).toBeLessThan(2000);
	} finally {
		await stopApp(app);
		removeAfterExit(dir);
	}
});

/** The line config.toml holds for `key`, its value as written, or null. */
function stored(config: string, key: string): string | null {
	const text = existsSync(config) ? fs.readFileSync(config, 'utf8') : '';
	const found = new RegExp(`^${key}\\s*=\\s*(.+)$`, 'm').exec(text);
	return found ? found[1].trim() : null;
}

/** The next read of the settings answered while the window shows a
 *  page whose address `on` matches. */
function settingsReadBy(page: Page, on: RegExp) {
	return page.waitForResponse(
		(res) =>
			new URL(res.url()).pathname === '/api/settings' &&
			res.request().method() === 'GET' &&
			on.test(page.url()),
		{ timeout: 30_000 }
	);
}

/** Clicks `control` and closes the window in the same turn of the
 *  page, waits for the app to exit, and says how long the window took
 *  to close. */
async function clickAndClose(
	app: ElectronApplication,
	page: Page,
	control: Locator
): Promise<number> {
	const exited = new Promise<void>((resolve) => {
		if (app.process().exitCode !== null) resolve();
		else app.process().once('exit', () => resolve());
	});
	let closedAt = 0;
	page.once('close', () => (closedAt = Date.now()));
	const askedAt = Date.now();
	await control.evaluate((button: HTMLElement) => {
		button.click();
		(
			window as unknown as { aniGui?: { windowControls?: { close(): void } } }
		).aniGui?.windowControls?.close();
	});
	await exited;
	expect(closedAt).toBeGreaterThan(0);
	return closedAt - askedAt;
}

test('the Auto-play switch flipped in the player just before the window closes is saved', async () => {
	test.setTimeout(150_000);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-settings-close-autoplay-'));
	const config = path.join(dir, 'config', 'ani-gui', 'config.toml');
	writeReplayConfig(dir, 'locale = "en"\nuse_custom_player_controls = true\n');
	const host = await clipServer();
	const app = await launchOn(dir);
	try {
		const page = await appWindow(app);
		const play = await routeRealPlay(page, {
			profile: dir,
			settings: { locale: 'en', use_custom_player_controls: true },
			stream: { upstreamUrl: `${host.origin}/clip.mp4`, mediaKind: 'mp4' }
		});
		// The player reads and writes the backend's own settings. The
		// switch is pressed once the player has read them, so the write
		// this case holds is the press's, not one racing that read.
		await page.route('**/api/settings', (r) => r.continue());
		const settingsRead = settingsReadBy(page, /\/play\//);
		await playFromContinue(page, play);
		await settingsRead;
		const toggle = page.getByRole('button', { name: 'Auto-play next episode' });
		await expect(toggle).toHaveAttribute('aria-pressed', 'false', { timeout: 30_000 });
		expect(stored(config, 'auto_play_next')).toBeNull();
		const took = await clickAndClose(app, page, toggle);
		expect(stored(config, 'auto_play_next')).toBe('true');
		expect(
			took,
			"the window closed this late: the renderer's answer did not let it go, or the runner was this slow"
		).toBeLessThan(2000);
	} finally {
		host.close();
		await stopApp(app);
		removeAfterExit(dir);
	}
});

/** A sign-in the keyring holds for `provider`, good for a day. */
function signIn(provider: string) {
	return {
		access_token: `token-${provider}`,
		refresh_token: null,
		expires_at_epoch_s: Math.floor(Date.now() / 1000) + 86_400,
		user_id: '1',
		username: `${provider}-tester`,
		avatar_url: null
	};
}

test('the primary tracker picked just before the window closes is saved', async () => {
	test.setTimeout(120_000);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-settings-close-primary-'));
	const config = path.join(dir, 'config', 'ani-gui', 'config.toml');
	const app = await launchOn(dir);
	try {
		// Signed in to both trackers: the page offers the one that does not
		// lead to be made primary.
		const anilist = signIn('anilist');
		const mal = signIn('mal');
		await app.evaluate(
			({ ipcMain }, tokens) => {
				ipcMain.removeHandler('ani-gui:account:get-token');
				ipcMain.handle('ani-gui:account:get-token', (_e, provider: string) =>
					provider in tokens
						? { ok: true, payload: tokens[provider as keyof typeof tokens] }
						: { ok: false, kind: 'not_found' }
				);
			},
			{ anilist, mal }
		);
		const page = await appWindow(app);
		// Make primary is pressed once the page has read the settings,
		// so the write this case holds is the press's, not one racing
		// that read.
		const settingsRead = settingsReadBy(page, /\/account/);
		await page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/account';
			document.body.appendChild(a);
			a.click();
			a.remove();
		});
		const make = page.getByRole('button', { name: 'Make primary' });
		await expect(make).toHaveCount(1, { timeout: 30_000 });
		await settingsRead;
		expect(stored(config, 'primary_account')).toBeNull();
		const took = await clickAndClose(app, page, make);
		expect(stored(config, 'primary_account')).toBe('"mal"');
		expect(
			took,
			"the window closed this late: the renderer's answer did not let it go, or the runner was this slow"
		).toBeLessThan(2000);
	} finally {
		await stopApp(app);
		removeAfterExit(dir);
	}
});
