/**
 * A value typed in Settings is saved when the window is closed before
 * its write would have gone, 300 ms after the last keystroke.
 *
 * Closing the window ends the page, and the quit that follows stops
 * the backend. The window's close is held while the page sends the
 * typed value and its write lands (electron/lib/settings-flush.cjs).
 * The spec types a value and closes the window at once, through the
 * titlebar's close, then reads the profile's config.toml once the app
 * has exited.
 *
 * Nothing is stubbed: the backend writes the scratch profile's
 * config.toml, and a test launch lets it reach no host.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, removeAfterExit, stopApp } from './launch';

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

test('a value typed just before the window closes is saved', async () => {
	test.setTimeout(120_000);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-settings-close-'));
	const config = path.join(dir, 'config', 'ani-gui', 'config.toml');
	// The profile is read after the app exits, so the launch is not
	// handed it to remove then; it is removed below.
	const app = await launchPackagedApp({
		...(process.env as Record<string, string>),
		HOME: dir,
		XDG_STATE_HOME: path.join(dir, 'state'),
		XDG_CONFIG_HOME: path.join(dir, 'config'),
		XDG_CACHE_HOME: path.join(dir, 'cache'),
		XDG_DATA_HOME: path.join(dir, 'data'),
		ANI_GUI_UNATTENDED: '1'
	}).catch((err: unknown) => {
		// A launch that never starts leaves the profile to remove here.
		removeAfterExit(dir);
		throw err;
	});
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
