/**
 * A test that never hands its app to stopApp fails, and its teardown
 * stops the app if it is still running (policy-guard.ts, stopsItsApps).
 *
 * Playwright's `app.close()` asks the app to quit and waits, with no
 * bound of its own, says nothing of a crash as it quits, and does not
 * kill what the app left in its group as stopApp does; an app a test
 * never stopped at all runs on into the tests after it.
 *
 * The guard's own check is called here, mid-test, where its answer
 * can be read; the fixture runs the same check after every test, where
 * an answer that is not empty fails the test, which the last test here
 * is expected to do. The first test ends its app with `app.close()` on
 * purpose and does not call stopApp itself: that ending is what it is
 * about.
 */
import { expect, stopUnstoppedLaunches, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** The app on a scratch profile of its own, removed once it has exited,
 *  with its window up: a stop mid-boot aborts the splash's load, which
 *  the app logs. */
async function launched() {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-stop-guard-'));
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
	try {
		await appWindow(app);
	} catch (err) {
		await stopApp(app);
		throw err;
	}
	return app;
}

test("an app the test ends with Playwright's close is reported, and stopped through stopApp", async () => {
	const app = await launched();
	const pid = app.process().pid;
	await app.close();
	expect(await stopUnstoppedLaunches()).toEqual([`app pid ${pid}: ended without stopApp`]);
});

test('an app the test leaves running is reported, and stopped', async () => {
	const app = await launched();
	const child = app.process();
	expect(await stopUnstoppedLaunches()).toEqual([`app pid ${child.pid}: still running, stopped through stopApp now`]);
	expect(child.exitCode !== null || child.signalCode !== null, 'the app has exited').toBe(true);
});

test('an app the test stops through stopApp is not reported', async () => {
	const app = await launched();
	await stopApp(app);
	expect(await stopUnstoppedLaunches()).toEqual([]);
});

test('an app stopped twice at once is stopped once', async () => {
	const app = await launched();
	// A second stop of its own would find the app ended by the first
	// stop's SIGTERM, a signal it did not send, and throw.
	await Promise.all([stopApp(app), stopApp(app)]);
	expect(await stopUnstoppedLaunches()).toEqual([]);
});

test('a test that leaves its app running fails at its end', async () => {
	// The fixture's check fails the test after its body has passed;
	// expected to fail, the test then passes. An expected failure does
	// not retire the worker.
	test.fail();
	const app = await launched();
	expect(app.process().exitCode, 'the app is running as the test ends').toBeNull();
});
