/**
 * A launch asked for once its test has been torn down is refused at
 * once (launch.ts launchPackagedApp, policy-guard.ts tornDown): the
 * body of a test the worker stopped on an unhandled error goes on
 * running, and an app it started now would be recorded after the
 * guard has stopped the test's apps, so nothing would stop it.
 *
 * The first test makes that happen on purpose and fails, as expected;
 * its worker stops after it, so the next test, in another worker, reads
 * from a file what the late launch came to.
 */
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './policy-guard';
import { launchPackagedApp, packagedBinary } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** Where the next test finds what the late launch came to: under the
 *  run's output directory, which every worker shares and each run
 *  starts empty. */
const outcomeFile = () => path.join(test.info().project.outputDir, 'torn-down-launch-outcome.json');

/** A scratch profile and the environment that names it. */
function scratch() {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-torn-down-launch-'));
	const env = {
		...process.env,
		HOME: profile,
		XDG_CONFIG_HOME: path.join(profile, 'config'),
		XDG_CACHE_HOME: path.join(profile, 'cache'),
		XDG_STATE_HOME: path.join(profile, 'state'),
		XDG_DATA_HOME: path.join(profile, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
	return { profile, env };
}

test('a launch asked for once its test has been torn down is refused', async () => {
	// An unhandled rejection fails the test, as expected, and the worker
	// stops on it, tearing the test down while this body goes on.
	test.fail();
	const file = outcomeFile();
	fs.rmSync(file, { force: true });
	// A launch under way holds the teardown, which waits for it, while
	// the body asks for another.
	const first = scratch();
	launchPackagedApp(first.env, { profile: first.profile }).catch(() => {});
	void Promise.reject(new Error('raised with a launch under way'));
	await new Promise((resolve) => setTimeout(resolve, 100));
	const second = scratch();
	const said = await launchPackagedApp(second.env, { profile: second.profile }).then(
		() => 'launched',
		(err: unknown) => (err instanceof Error ? err.message : String(err))
	);
	fs.writeFileSync(file, JSON.stringify({ said, profileLeft: existsSync(second.profile) }));
});

test('the launch asked for after the teardown was refused, and its profile removed', () => {
	const file = outcomeFile();
	expect(existsSync(file), 'what the test before this one left (the two run together)').toBe(true);
	const outcome = JSON.parse(fs.readFileSync(file, 'utf8'));
	fs.rmSync(file, { force: true });
	expect(outcome.said).toMatch(/not launched: its test had been torn down/);
	expect(outcome.profileLeft).toBe(false);
});
