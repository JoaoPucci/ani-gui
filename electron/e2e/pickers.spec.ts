/**
 * The Browse pickers open over the app's window: the folder picker
 * (the download dialog's folder) and the file picker (Settings'
 * external player and Syncplay programs). Opened with no window, the
 * app went on taking clicks behind a picker, and on Linux the picker
 * could come up behind the app's window.
 *
 * A native picker cannot be driven from here, so the spec swaps the
 * main process's `dialog.showOpenDialog` for one that records what it
 * was handed and answers a cancel, then asks for each picker through
 * the bridge the download dialog and Settings use
 * (`window.aniGui.pickDirectory` and `.pickFile`). A picker opens over
 * a window when it is handed one ahead of its options
 * (electron/lib/pickers.cjs); the window recorded must be the one
 * whose page asked.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ElectronApplication } from '@playwright/test';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** What the swapped picker was handed, call by call. */
type PickerCall = { args: number; owner: string | null };

function launch(): Promise<ElectronApplication> {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-pickers-'));
	return launchPackagedApp(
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
}

test('each Browse picker opens over the window that asked for it', async () => {
	const app = await launch();
	try {
		const page = await appWindow(app);
		await page.waitForURL((u) => u.protocol === 'app:');
		const asker = page.url();
		await app.evaluate(({ dialog, BrowserWindow }) => {
			const calls: PickerCall[] = [];
			(globalThis as unknown as { __pickerCalls: PickerCall[] }).__pickerCalls = calls;
			dialog.showOpenDialog = ((...args: unknown[]) => {
				const owner = args.length > 1 && args[0] instanceof BrowserWindow ? args[0] : null;
				calls.push({ args: args.length, owner: owner ? owner.webContents.getURL() : null });
				return Promise.resolve({ canceled: true, filePaths: [] });
			}) as typeof dialog.showOpenDialog;
		});
		const answers = await page.evaluate(async () => {
			const bridge = (
				window as unknown as {
					aniGui: {
						pickDirectory(o: object): Promise<string | null>;
						pickFile(o: object): Promise<string | null>;
					};
				}
			).aniGui;
			return [await bridge.pickDirectory({}), await bridge.pickFile({})];
		});
		expect(answers).toEqual([null, null]);
		const calls = await app.evaluate(
			() => (globalThis as unknown as { __pickerCalls: PickerCall[] }).__pickerCalls
		);
		expect(calls, 'a picker was opened without the window that asked for it').toEqual([
			{ args: 2, owner: asker },
			{ args: 2, owner: asker }
		]);
	} finally {
		await stopApp(app);
	}
});
