/**
 * The launch helper's waits for a window (appWindow, splashWindow) give
 * up at once on an app that has exited, and say so.
 *
 * A launch that fails ends the app: a test run's failed boot exits at
 * once, with no dialog (lib/e2e-launch-env.cjs), and a crash ends it
 * too. A spec waiting for the app's window used to go on
 * polling an app with no windows left until its own bound ran out, a
 * minute later, and then reported only that no window had come — the
 * exit, which is the finding, went unsaid, and the wait cost the run a
 * minute every time.
 *
 * The app is launched, found, and stopped the way every spec stops one
 * (stopApp); the waits are then asked again. Its profile is a scratch
 * directory of its own, removed once the app has exited
 * (launchPackagedApp).
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, splashWindow, stopApp } from './launch';

/** Far below either wait's own bound (a minute, half a minute), and far
 *  above what an answer about an exited app takes. */
const PROMPT_MS = 5_000;

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** What `wait` came to within PROMPT_MS: its error's message, a window
 *  it found, or that it was still waiting. */
async function outcome(wait: () => Promise<unknown>): Promise<string> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<string>((resolve) => {
		timer = setTimeout(() => resolve(`still waiting after ${PROMPT_MS} ms`), PROMPT_MS);
	});
	try {
		return await Promise.race([
			wait().then(
				() => 'found a window',
				(err: unknown) => (err instanceof Error ? err.message : String(err))
			),
			late
		]);
	} finally {
		clearTimeout(timer);
	}
}

test('a wait for a window on an app that has exited fails at once, saying the app exited', async () => {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-exited-'));
	const app = await launchPackagedApp(
		{
			...process.env,
			HOME: profile,
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_DATA_HOME: path.join(profile, 'data')
		},
		{ profile }
	);
	try {
		await appWindow(app);
	} finally {
		// Stopped whether or not its window came, so a launch whose wait
		// throws here leaves nothing running. (One whose window never
		// comes hits the test's own timeout first, and is stopped by the
		// test's teardown, policy-guard.ts's stopsItsApps.)
		await stopApp(app);
	}

	expect(await outcome(() => appWindow(app))).toMatch(/^no app window: the app (exited|was ended)/);
	expect(await outcome(() => splashWindow(app))).toMatch(/^no splash: the app (exited|was ended)/);
});
