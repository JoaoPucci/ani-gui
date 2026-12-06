/**
 * The video sources' rollout switch end to end, on the packaged app,
 * in each state.
 *
 * `video_sources` (backend/src/offer/mode.rs) chooses between the
 * released way of finding video and the video sources. The backend
 * reads it in one function, which hands each entry point its mode. No
 * entry point has a branch for the new mode yet, so the two states
 * show the same app: what is asserted is what the switch itself comes
 * to on a real launch, through the same `window.aniGui.flags` the
 * renderer's `flagOn` reads, and that the app opens its window in
 * both. The mode the backend derives from those flags is its own
 * tests' (backend/src/offer/mode_test.rs). Each entry point's
 * behaviour in each state joins this file with the change that gives
 * it a branch.
 *
 * Off is the default and every unverified file's answer: no file
 * named, and a file turning it on that nobody signed. On is a file
 * signed by the test-run key, which only a test-run build trusts.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile, type Signer } from '../flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from '../launch';

const FLAG = 'video_sources';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A scratch profile for one launch: its HOME and XDG directories. */
function scratchProfile(): { dir: string; env: Record<string, string> } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-video-sources-'));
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

/** Launch the app with the flags file `file` returns for the profile's
 *  directory (or none), and read what the window was opened with. */
async function launchWith(
	file: (dir: string) => string | null
): Promise<{ origin: unknown; flags: unknown }> {
	const { dir, env } = scratchProfile();
	const named = file(dir);
	const app = await launchPackagedApp(
		{ ...(process.env as Record<string, string>), ...env },
		{ profile: dir, ...(named === null ? {} : { flagsFile: named }) }
	);
	try {
		const page = await appWindow(app);
		return await page.evaluate(() => ({
			origin: window.aniGui?.flagsOrigin,
			flags: window.aniGui?.flags
		}));
	} finally {
		await stopApp(app);
	}
}

const turnOn = (signer: Signer) => (dir: string) => writeFlagsFile(dir, { [FLAG]: true }, signer);

test('video_sources off: no flags file named, the default', async () => {
	expect(await launchWith(() => null)).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
});

test('video_sources off: a file turns it on, but nobody signed it', async () => {
	expect(await launchWith(turnOn('unsigned'))).toMatchObject({
		origin: 'test',
		flags: { [FLAG]: false }
	});
});

test('video_sources on: a file turns it on, signed by the test-run key', async () => {
	expect(await launchWith(turnOn('test-run key'))).toMatchObject({
		origin: 'test',
		flags: { [FLAG]: true }
	});
});
