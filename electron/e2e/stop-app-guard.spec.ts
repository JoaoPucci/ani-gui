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
 * an answer that is not empty fails the test, which one test here is
 * expected to do. The first test ends its app with `app.close()` on
 * purpose and does not call stopApp itself: that ending is what it is
 * about.
 */
import { expect, stopUnstoppedLaunches, test } from './policy-guard';
import type { ChildProcess } from 'node:child_process';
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

test("an app the test ends with Playwright's close is reported", async () => {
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

test('an app is stopped once, however often stopApp is asked', async () => {
	const app = await launched();
	// A second stop of its own, under way beside the first, would count
	// only the signals it sent itself.
	const first = stopApp(app);
	expect(stopApp(app), 'the second call settles with the first stop').toBe(first);
	await first;
	expect(await stopUnstoppedLaunches()).toEqual([]);
});

/** The app the next test leaves running, for the test after it. */
let leftRunning: ChildProcess | undefined;

test('a test that leaves its app running fails at its end', async () => {
	// The fixture's check fails the test after its body has passed;
	// expected to fail, the test then passes. Any failure would satisfy
	// that, so the next test checks that this one's teardown stopped the
	// app. An expected failure does not retire the worker: the next test
	// runs in the same one, after this teardown.
	test.fail();
	const app = await launched();
	leftRunning = app.process();
	expect(leftRunning.exitCode, 'the app is running as the test ends').toBeNull();
});

test("the last test's app was stopped by its teardown", () => {
	expect(leftRunning, 'the last test launched its app').toBeDefined();
	expect(
		leftRunning!.exitCode !== null || leftRunning!.signalCode !== null,
		'the app the last test left running has exited'
	).toBe(true);
});
