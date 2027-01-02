/**
 * What the viewer types over the command a player type change brought
 * replaces it, once it has landed. Pressing a type in Settings asks
 * the backend what the command becomes
 * (`/api/external-player/after-kind-change`), and the answer is written
 * into the command field when it lands. A viewer who clicked into the
 * field meanwhile types over it: it is selected as it lands
 * ($lib/written-field), so "x" reads "x", not "vlcx" with the caret
 * left after what was written.
 *
 * The answer is the backend's own, held here until the viewer is in
 * the field, then let through. A fresh profile's command is `mpv` on
 * the mpv type, which the backend's rule turns into `vlc` going to VLC.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';

/** A message from the shipped English catalogue. */
function message(file: string, key: string): string {
	const p = path.resolve(__dirname, '../../frontend/messages/en', `${file}.json`);
	return JSON.parse(fs.readFileSync(p, 'utf8'))[key] as string;
}

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

test('typing over the command a type change brought replaces it', async () => {
	test.setTimeout(120_000);
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-settings-command-'));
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
		{ profile: dir }
	);
	// Lets the held answer through; set once it is held.
	let letThrough: () => void = () => {};
	try {
		const page = await appWindow(app);
		await page.evaluate(() => {
			const a = document.createElement('a');
			a.href = '/settings';
			document.body.appendChild(a);
			a.click();
			a.remove();
		});
		const field = page.getByLabel(message('settings', 'field_external_player_key'), {
			exact: true
		});
		await expect(field).toHaveValue('mpv', { timeout: 30_000 });

		let holding: () => void = () => {};
		const isHeld = new Promise<void>((r) => (holding = r));
		const held = new Promise<void>((r) => (letThrough = r));
		await page.route(
			(url) => url.pathname === '/api/external-player/after-kind-change',
			async (r) => {
				holding();
				await held;
				await r.continue();
			}
		);
		await page
			.getByRole('group', { name: message('settings', 'external_player_kind_aria_label') })
			.getByRole('button', { name: message('settings', 'external_player_kind_vlc') })
			.click();
		await isHeld;
		await field.click();
		letThrough();
		await expect(field).toHaveValue('vlc');
		await page.keyboard.type('x');
		await expect(field).toHaveValue('x');
	} finally {
		// A failure while it is held leaves nothing waiting on it.
		letThrough();
		await stopApp(app);
	}
});
