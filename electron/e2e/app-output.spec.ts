/**
 * What the app says while it launches reaches the report of a test
 * that fails, and the policy guard reads it too.
 *
 * Playwright's driver owns the app's stdout and stderr until its launch
 * resolves, and that launch waits for every page the app has to finish
 * attaching. A boot that stalls holds the launch for as long as it
 * stalls: on CI, launches have taken two minutes and ended in a failed
 * boot (exit code 1). The line saying why — the main process's
 * "[main] startup failed: …" — was written during the launch, and the
 * record began only once the launch had resolved, so the report showed
 * an exit code and nothing about the cause.
 *
 * Chromium announces its DevTools endpoint on stderr before Playwright
 * can attach to it, so before every launch resolves: that line is in
 * the record of a launch read from its start, and in no other.
 */
import { appOutputs, expect, guardPolicy, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

test('what the app writes during its launch is in its record, and its policy guard reads from the same start', async () => {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-app-output-'));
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
		const records = appOutputs();
		expect(records, 'one record for the one launch').toHaveLength(1);
		expect(records[0], 'the record holds a line the app wrote before its launch resolved').toMatch(
			/^\[stderr\] DevTools listening on ws:\/\//m
		);
		expect(
			(guardPolicy(app) as { readsFrom?: string }).readsFrom,
			'the policy guard reads the app from its spawn'
		).toBe('spawn');
		// Let the boot finish before stopping the app: a stop mid-boot
		// aborts the splash's load, which the app logs.
		await appWindow(app);
	} finally {
		await stopApp(app);
	}
});
