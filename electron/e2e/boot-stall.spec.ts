/**
 * A launch that hits CI's boot stall is abandoned while Playwright's
 * launch is still blocked on it and made once more, on the profile as
 * the spec left it; a second stall fails it (lib/cold-launch.cjs,
 * launchPackagedApp in ./launch.ts).
 *
 * The stall's signature is made, though not its cause, which is not
 * known: Chromium's `--renderer-startup-dialog` pauses each renderer
 * as it starts, until a SIGUSR1 nobody here sends. The
 * backend starts and the splash gets through its first two steps;
 * the splash never paints and the first page never commits, so the
 * splash goes stuck 16 s in, as it did in every stall CI recorded.
 * Each test runs a hard-linked copy of the packaged tree whose
 * launcher passes the switch on its first run, or on every run, and
 * on such a run leaves a mark in the profile, which a fresh profile no
 * longer holds. Everything else is the packaged app's own.
 *
 * Processes: each app is stopped through stopApp, or by the helper's
 * own abandon of a stalled launch, which kills it outright through its
 * own process group, while provably the app's, rather than ask it to
 * quit (killedOutright says why). The profiles are scratch directories
 * the helper removes once their app has exited.
 */
import { expect, test, appOutputs } from './policy-guard';
import { execFileSync } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BootStall, isBootStall } from '../lib/cold-launch.cjs';
import { appWindow, launchPackagedApp, packagedBinary, removeAfterExit, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const copies = path.join(path.dirname(path.dirname(packagedBinary)), 'e2e-boot-stall');

test.afterAll(() => {
	fs.rmSync(copies, { recursive: true, force: true });
});

/** The mark a stalled run leaves in its profile's config directory. */
const MARK = 'stalled-run-was-here';

/** A copy of the packaged tree whose launcher stalls the app's boot on
 *  its first run (`first`) or on every run (`every`); returns that
 *  launcher. Hard links, so it costs no space: the copy's launcher is
 *  renamed (its link only) and a new one written in its place, which
 *  runs it. */
function stallingTree(name: string, when: 'first' | 'every'): string {
	const root = path.join(copies, name);
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(copies, { recursive: true });
	execFileSync('cp', ['-al', path.dirname(packagedBinary), root]);
	const launcher = path.join(root, path.basename(packagedBinary));
	fs.renameSync(launcher, `${launcher}.launcher`);
	const stalls = when === 'every' ? 'true' : `mkdir "$here/.stalled" 2>/dev/null`;
	fs.writeFileSync(
		launcher,
		[
			'#!/bin/bash',
			'here="$(dirname "$(readlink -f "$0")")"',
			`if ${stalls}; then`,
			`  : > "$XDG_CONFIG_HOME/${MARK}"`,
			`  exec "$here/${path.basename(launcher)}.launcher" --renderer-startup-dialog "$@"`,
			'fi',
			`exec "$here/${path.basename(launcher)}.launcher" "$@"`,
			''
		].join('\n'),
		{ mode: 0o755 }
	);
	return launcher;
}

/** Asserts that the record of an abandoned launch (`record`, all its
 *  app wrote until it ended) shows the app killed outright, its quit
 *  never run. An app that quits closes its windows first, which lets
 *  Playwright's launch, still pending on it, go on to evaluate in the
 *  main process while that process is on its way out. Playwright does
 *  that from an event listener of its own, whose failure no caller can
 *  catch, and the worker takes it for an unhandled error: it fails the
 *  test and stops, tearing the test down under the relaunch still to
 *  come, this spec's copies of the packaged tree included (CI run
 *  52770688188: the relaunch's spawn found its launcher gone). */
function killedOutright(record: string): void {
	expect(record.split('\n')[0], 'the abandoned app was killed outright').toMatch(/: ended by SIGKILL$/);
	expect(record, 'the abandoned app ran no quit').not.toContain('[main] splash closed before the boot was done');
}

/** A scratch profile holding a config file of the spec's own. */
function scratchProfile() {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-boot-stall-'));
	const config = path.join(tmp, 'config');
	fs.mkdirSync(path.join(config, 'ani-gui'), { recursive: true });
	fs.writeFileSync(path.join(config, 'ani-gui', 'config.toml'), 'locale = "en"\n');
	return {
		tmp,
		config,
		env: {
			...process.env,
			HOME: tmp,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: config,
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		}
	};
}

test('a launch whose boot stalls is abandoned and made once more, on the profile as the spec left it', async () => {
	test.setTimeout(60_000);
	const timeoutBefore = test.info().timeout;
	const binary = stallingTree('first', 'first');
	const { tmp, config, env } = scratchProfile();
	const app = await launchPackagedApp(env, { binary, profile: tmp });
	try {
		const page = await appWindow(app);
		expect(page.url()).toMatch(/^app:\/\//);

		// Two launches: the stalled one, abandoned, and the one handed over.
		const records = appOutputs();
		expect(records).toHaveLength(2);
		expect(isBootStall(records[1]), records[1]).toBe(false);

		// Said where a reader of the run finds it, with all the abandoned
		// app wrote until it was stopped, and the relaunch given the time
		// the stalled launch took.
		expect(test.info().annotations.map((a) => a.type)).toContain('boot stall');
		const attached = test.info().attachments.find((a) => a.name === 'stalled launch: app output');
		const stalled = attached?.body?.toString() ?? '';
		expect(stalled, 'the stall attached').toContain('[main] splash stuck');
		killedOutright(stalled);
		expect(test.info().timeout).toBeGreaterThan(timeoutBefore);

		// The profile is the spec's again: its own file kept, the stalled
		// run's mark gone.
		expect(fs.readFileSync(path.join(config, 'ani-gui', 'config.toml'), 'utf8')).toBe('locale = "en"\n');
		expect(existsSync(path.join(config, MARK))).toBe(false);
	} finally {
		await stopApp(app);
	}
});

test('a launch whose boot stalls again fails, saying so', async () => {
	test.setTimeout(90_000);
	const binary = stallingTree('every', 'every');
	const { tmp, env } = scratchProfile();
	const err = await launchPackagedApp(env, { binary, profile: tmp }).then(
		() => null,
		(e: unknown) => e as BootStall
	);
	expect(err?.message).toMatch(/boot stalled again on its one relaunch/);
	expect(isBootStall(err?.output ?? ''), err?.output).toBe(true);
	expect(appOutputs()).toHaveLength(2);
	killedOutright(err?.record ?? '');
});

test('a stalled launch that names no profile is not made again', async () => {
	test.setTimeout(60_000);
	const binary = stallingTree('no-profile', 'first');
	const { tmp, env } = scratchProfile();
	try {
		const err = await launchPackagedApp(env, { binary }).then(
			() => null,
			(e: unknown) => e as Error & { cause?: BootStall }
		);
		expect(err?.message).toMatch(/named no profile to start afresh/);
		expect(isBootStall(err?.cause?.output ?? ''), err?.cause?.output).toBe(true);
		expect(appOutputs()).toHaveLength(1);
		killedOutright(err?.cause?.record ?? '');
	} finally {
		removeAfterExit(tmp);
	}
});

/** Where the next test finds how the torn-down test's launch ended: the
 *  worker that ran it stops after it, and the next test runs in another.
 *  Under the run's output directory, which every worker shares and each
 *  run starts empty. */
const tornDownOutcome = () => path.join(test.info().project.outputDir, 'boot-stall-torn-down-outcome.json');

test('a stalled launch whose test is torn down under it is not made again', async () => {
	test.setTimeout(60_000);
	// An unhandled rejection fails the test, as expected, and the worker
	// stops on it, tearing the test down while its body is still in the
	// abandon, as Playwright's own did on CI (run 52770688188).
	test.fail();
	fs.rmSync(tornDownOutcome(), { force: true });
	const binary = stallingTree('torn-down', 'every');
	const { tmp, env } = scratchProfile();
	// The helper grows the test's timeout as the stall is seen, right
	// before the abandon: the rejection is raised there.
	const info = test.info();
	const grow = info.setTimeout.bind(info);
	info.setTimeout = (timeout: number) => {
		info.setTimeout = grow;
		void Promise.reject(new Error('raised as the stall was seen'));
		grow(timeout);
	};
	const outcomeFile = tornDownOutcome();
	const outcome = (said: Record<string, unknown>) =>
		fs.writeFileSync(outcomeFile, JSON.stringify({ ...said, apps: appOutputs().length }));
	await launchPackagedApp(env, { binary, profile: tmp }).then(
		(app) => {
			outcome({ launched: true });
			return stopApp(app);
		},
		(err: unknown) => outcome({ error: err instanceof Error ? err.message : String(err) })
	);
});

test('the launch of the test torn down under it was refused, and nothing else was launched', () => {
	expect(existsSync(tornDownOutcome()), 'what the test before this one left (the two run together)').toBe(true);
	const said = JSON.parse(fs.readFileSync(tornDownOutcome(), 'utf8'));
	fs.rmSync(tornDownOutcome(), { force: true });
	expect(said.error).toMatch(/not launched again: its test had been torn down/);
	expect(said.apps, 'the stalled launch alone').toBe(1);
});
