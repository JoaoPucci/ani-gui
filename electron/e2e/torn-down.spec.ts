/**
 * A test counts as ended once its teardown has begun, whatever its
 * status says (policy-guard.ts tornDown). A worker that stops on an
 * unhandled error fails the running test and tears it down while its
 * body goes on, with a status that reads 'failed', as a soft
 * assertion's does; a stalled launch that body is abandoning is then not
 * made again (launch.ts, lib/cold-launch.cjs relaunchRefusal), and
 * boot-stall.spec.ts makes that happen. The teardown also waits for a
 * launch still under way, so the app it hands over is stopped with the
 * test's others and nothing the test set up is removed under it.
 *
 * The tests run in order, each after the one it reads has been torn
 * down. The first two launch nothing.
 */
import type { TestInfo } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, settleLaunchesUnderWay, test, tornDown } from './policy-guard';
import { launchPackagedApp, packagedBinary, stopApp } from './launch';

test.describe.configure({ mode: 'serial' });

let earlier: TestInfo | undefined;

test('a test still running has not been torn down', () => {
	earlier = test.info();
	expect(tornDown(earlier)).toBe(false);
});

test('a test whose teardown has run has been torn down', () => {
	test.skip(earlier === undefined, 'reads the test before this one, which did not run');
	expect(earlier !== undefined && tornDown(earlier)).toBe(true);
	expect(tornDown(test.info())).toBe(false);
});

/** The app's process once the launch has handed it over: read as it
 *  does, since an app that has been closed has no process to ask for. */
let handedOver: Promise<ChildProcess> | undefined;

test('a launch still under way when its test ends is waited for, and its app stopped', async () => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
	// The app is handed over only after the body has ended, so the body
	// never calls stopApp on it: the teardown stops it, and fails the
	// test for not having done so itself.
	test.fail();
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-torn-down-'));
	const launch = launchPackagedApp(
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
	handedOver = launch.then((app) => app.process());
	handedOver.catch(() => {});
});

test('the app of a launch its test left under way had been stopped when that test ended', async () => {
	test.skip(handedOver === undefined, 'reads the launch the test before this one made, which did not run');
	const child = await handedOver;
	expect(child, 'the launch handed its app over').toBeDefined();
	expect(child?.exitCode !== null || child?.signalCode !== null, 'the app had ended').toBe(true);
});

test('a launch still under way past the bound of its wait is named once, and not waited on again', async () => {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-torn-down-'));
	const launch = launchPackagedApp(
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
		// No launch is done in a millisecond.
		expect(await settleLaunchesUnderWay(1)).toEqual([
			expect.stringMatching(/^a launch of .*\/ani-gui still under way 1 ms after its test ended$/)
		]);
		expect(await settleLaunchesUnderWay(1), 'named once').toEqual([]);
	} finally {
		await stopApp(await launch);
	}
});
