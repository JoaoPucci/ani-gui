/**
 * The one way an e2e spec launches the packaged app.
 *
 * Every launch here is muted. A headless launch under Xvfb hides the
 * window, not the audio: the app still opens the host's audio device,
 * and test runs have played sound on the desktop of whoever was
 * running them. Muting is easy to forget in a new spec and silent
 * when forgotten, so specs do not pass switches of their own —
 * tests/arch/e2e_launch.sh keeps Playwright's Electron driver in this
 * file alone, and smoke.spec.ts asks the running app whether the
 * switch arrived.
 *
 * Every launch here also refuses a display someone may be looking at
 * (lib/e2e-display.cjs): outside CI the suite runs inside the private
 * headless GNOME Shell session of tools/headless-wayland.sh, on
 * Wayland; in CI, on the runner's Xvfb. Test windows opened on the
 * desktop of whoever ran the suite before this, even under xvfb-run.
 * smoke.spec.ts asks the running app which platform it landed on.
 *
 * And every launch here keeps the app off the network. A spec's
 * stubs answer only what the renderer asks after they are set, and the
 * first page asks before then. The launched app gets a proxy that
 * refuses every connection beyond this machine and records it
 * (outboundAttempts), the backend's and Chromium's alike;
 * smoke.spec.ts asks the backend for something only GitHub knows and
 * finds the attempt there, and chromium-proxy.spec.ts finds a request
 * the main process's session made.
 *
 * Pre-condition: `pnpm run package:e2e` (or the chained `pnpm e2e`)
 * has produced `dist-e2e/linux-unpacked/`.
 */
import {
	_electron,
	type BrowserContext,
	type ElectronApplication,
	type Page
} from '@playwright/test';
import { type ChildProcess, type SpawnOptions, type StdioOptions } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { launchRefusal } from '../lib/e2e-display.cjs';
import { BootStall, isClosedTargetError, relaunchRefusal, retryBootStall, watchLaunch } from '../lib/cold-launch.cjs';
import { appEnv, proxySwitches } from '../lib/e2e-launch-env.cjs';
import { groupEmpty, statFields, stopOwnGroup } from '../lib/own-group.cjs';
import {
	expect,
	guardOutput,
	guardPolicy,
	guardSpawned,
	recordAppOutput,
	recordLaunch,
	recordLaunchUnderWay,
	test,
	tornDown
} from './policy-guard';
import { answer } from './stubs';

/** The e2e package (`pnpm run package:e2e`, lib/e2e-package.cjs):
 *  electron-builder's unpacked tree of the release's Linux package —
 *  the production code path: the `app://` protocol handler, the bundled
 *  SvelteKit assets and the sidecar backend under
 *  `process.resourcesPath` — except that its backend is a test-run
 *  build, so a flags file signed by the test-run key can turn a flag
 *  on (flags-file.ts). */
export const packagedBinary = path.join(
	path.resolve(__dirname, '..'),
	'dist-e2e/linux-unpacked/ani-gui'
);

/** The switches every test launch carries.
 *
 *  `--no-sandbox` because chrome-sandbox in the unpackaged
 *  linux-unpacked dir isn't SUID; the .deb's postinst fixes that for
 *  installed copies, and these tests run the pre-install artifact.
 *
 *  `--mute-audio` so a test run makes no sound. */
export const testLaunchSwitches = ['--no-sandbox', '--mute-audio'] as const;

/** A proxy that lets nothing through. It answers every request with
 *  403 and closes, and records the request line: `CONNECT host:port`
 *  for HTTPS, the absolute URL's request line for plain HTTP. */
async function refusingProxy(): Promise<{ origin: string; seen: string[]; close: () => void }> {
	const seen: string[] = [];
	const server = net.createServer((socket) => {
		let head = '';
		socket.on('data', (chunk) => {
			if (head.includes('\r\n')) return;
			head += chunk.toString('latin1');
			const end = head.indexOf('\r\n');
			if (end < 0) return;
			// `CONNECT host:port HTTP/1.1` or `GET http://… HTTP/1.1`.
			seen.push(head.slice(0, end).replace(/ HTTP\/\d(\.\d)?$/, ''));
			socket.end('HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\nconnection: close\r\n\r\n');
		});
		socket.on('error', () => socket.destroy());
	});
	await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
	// Never what keeps the test worker alive.
	server.unref();
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}

/** Node's child_process module itself, not a copy of its exports: the
 *  object whose `spawn` Playwright's driver calls, in this process, to
 *  start the app. */
const childProcess = createRequire(__filename)('node:child_process') as typeof import('node:child_process');

/** The packaged binaries a launch is under way for, each with how many
 *  launches of it are. */
const launching = new Map<string, number>();

/** The processes whose output is read from their spawn. Kept by the
 *  process itself, not its pid, so a launch that never resolved leaves
 *  nothing a later app given the same pid could be mistaken for. */
const readFromSpawn = new WeakSet<ChildProcess>();

/** `spawn` as Node has it, for spawnPackagedApp, which reads its own
 *  child from the spawn already and must not be read a second time
 *  while a launch of the same binary is under way. */
const unwrappedSpawn = childProcess.spawn;

/**
 * Read the output of every app a launch here starts from the moment it
 * is spawned. Playwright's driver hands the app's process over only
 * once its launch has resolved, and the launch waits for every page the
 * app has to finish attaching; a boot that stalls holds it for as long
 * as it stalls (on CI, two minutes), and whatever the app wrote
 * meanwhile, its main process's account of a failed boot included,
 * went unread. So the driver's own spawn of a packaged binary a launch
 * here is waiting on is seen as it returns, and the child's stdout and
 * stderr are read before a byte of either can have been delivered: by
 * the record a failing test reports (recordAppOutput) and by the
 * policy guard (guardSpawned).
 *
 * The driver runs in this process and calls `spawn` off the module
 * object, so replacing it there reaches its call. A later Playwright
 * that starts the app some other way leaves the spawn unseen: the
 * launch then reads the app from the moment it resolved, as before,
 * and says so in the record and the guard (`readsFrom`), and
 * app-output.spec.ts fails.
 */
function readSpawnsFromTheStart(): void {
	if (readingSpawns) return;
	readingSpawns = true;
	childProcess.spawn = function (this: unknown, ...args: unknown[]) {
		const child = (unwrappedSpawn as (...a: unknown[]) => ChildProcess).apply(this, args);
		if (typeof args[0] === 'string' && launching.has(args[0])) {
			const output = recordAppOutput(child);
			guardSpawned(child);
			readFromSpawn.add(child);
			// The launch this spawn is for, told by the refusing proxy its
			// environment names, which is each launch's own.
			const origin = (args[2] as SpawnOptions | undefined)?.env?.http_proxy;
			if (origin) spawnWatchers.get(origin)?.(child, output);
		}
		return child;
	} as typeof unwrappedSpawn;
}
let readingSpawns = false;

/** The launches under way whose app's output is watched for the boot
 *  stall, each told of its app as it is spawned: by the origin of the
 *  launch's refusing proxy. */
const spawnWatchers = new Map<string, (child: ChildProcess, output: () => string) => void>();

/** Removes the scratch directory `dir`, that path alone. A failure is
 *  reported, never thrown: it would surface in whatever test is running
 *  when the app exits, or hide the launch failure being reported. */
function removeScratch(dir: string): void {
	try {
		fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	} catch (err) {
		console.warn(`e2e: could not remove the scratch profile ${dir}: ${err}`);
	}
}

/** How long the backend may go on after the app has exited: the app
 *  stops it as it quits without waiting, and its shutdown allows 3 s
 *  for requests in flight and 5 s for teardown (backend/src/shutdown.rs). */
const BACKEND_STOP_MS = 10_000;

/** Profiles removed when their app exited, removed again once their
 *  backend has had time to stop, in case it wrote there on its way out;
 *  and again as the test worker exits, if that comes first. */
const removedProfiles = new Set<string>();
process.once('exit', () => {
	for (const dir of removedProfiles) removeScratch(dir);
});

export function removeAfterExit(dir: string): void {
	removeScratch(dir);
	removedProfiles.add(dir);
	setTimeout(() => {
		removeScratch(dir);
		removedProfiles.delete(dir);
	}, BACKEND_STOP_MS).unref();
}

/** The backend the app's main process `pid` started: its child running
 *  the backend binary, once there is one. With desktop-env.spec.ts's
 *  backendPid, one of the two places a test reads a process's children
 *  (docs/testing.md): of an app process the test launched, or verified
 *  as its own, while it runs, and only to wait on the backend
 *  (profileWriters) or read what it was started with. */
export function backendOf(pid: number): number | null {
	const kids = fs
		.readdirSync(`/proc/${pid}/task`)
		.flatMap((tid) => {
			try {
				return fs.readFileSync(`/proc/${pid}/task/${tid}/children`, 'utf-8').split(' ');
			} catch {
				return []; // a thread that ended in between
			}
		})
		.filter(Boolean)
		.map(Number);
	return (
		kids.find((kid) => {
			try {
				return path.basename(fs.readlinkSync(`/proc/${kid}/exe`)) === 'ani-gui-backend';
			} catch {
				return false;
			}
		}) ?? null
	);
}

/** The process group `member` leads, or null: one it merely belongs
 *  to may be someone else's, the test worker's own among them. */
function groupLed(member: number): number | null {
	try {
		const pgrp = statFields(fs.readFileSync(`/proc/${member}/stat`, 'utf8'))?.pgrp;
		return pgrp === member ? pgrp : null;
	} catch {
		return null; // gone already: nothing of it is left to wait for
	}
}

/** The process groups that can go on writing into the profile of the
 *  app whose main process is `pid` after that process has exited: the
 *  group it leads, which its Chromium helpers share and leave after it,
 *  and the group its backend leads (lib/backend-spawn.cjs). The app's
 *  quit asks the backend to stop without waiting for it (main.js
 *  killBackendTree), and a main process that dies leaves it to notice
 *  its stdin close; either way it can write while it stops. Read while
 *  the main process is still the app's, before it is reaped: once it
 *  has gone nothing leads from it to either, and a backend not yet
 *  started when this is read is not among them. Ids to wait on
 *  (removeWhenGone), never to signal. */
export function profileWriters(pid: number): number[] {
	const groups = new Set<number>();
	const main = groupLed(pid);
	if (main) groups.add(main);
	let backend: number | null = null;
	try {
		backend = backendOf(pid);
	} catch {
		// The main process went while its children were read.
	}
	const own = backend ? groupLed(backend) : null;
	if (own) groups.add(own);
	return [...groups];
}

/** Removes the scratch profile `dir`, that path alone, once every
 *  process group in `groups` (profileWriters) has emptied. A recursive
 *  removal racing a process that still writes there fails with
 *  ENOTEMPTY: the writer adds an entry to a directory the removal has
 *  already emptied, and the directory's own removal then finds it. The
 *  groups are waited for, never signalled. One still not empty after
 *  BACKEND_STOP_MS means something the app started outlived it by more
 *  than its backend's own bound to stop: that fails the test, as a soft
 *  failure so that an error the test is already ending with is still
 *  the one reported (a stop that refused leaves the app running, and
 *  so its group), and the profile is left in place, named in it. */
export async function removeWhenGone(dir: string, groups: Iterable<number>): Promise<void> {
	const waiting = await groupsLeft(groups);
	expect
		.soft(
			waiting,
			`process groups still running ${BACKEND_STOP_MS} ms after the app was stopped; ` +
				`its profile ${dir} is left in place`
		)
		.toEqual([]);
	if (waiting.length === 0) fs.rmSync(dir, { recursive: true, force: true });
}

/** Waits up to BACKEND_STOP_MS for every process group in `groups` to
 *  empty, and resolves with those still not empty then. Waited for,
 *  never signalled. A spec that launches the app again on the same
 *  profile waits for its last app's groups (profileWriters) with it, so
 *  the next launch does not meet a backend still writing there. */
export async function groupsLeft(groups: Iterable<number>): Promise<number[]> {
	const waiting = new Set(groups);
	const until = Date.now() + BACKEND_STOP_MS;
	for (;;) {
		for (const group of waiting) if (groupEmpty(group)) waiting.delete(group);
		if (waiting.size === 0 || Date.now() >= until) break;
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
	return [...waiting];
}

/** Launch the packaged app with `env` as its whole environment, as a
 *  test run — unless that environment leads to a display someone may
 *  be looking at, which throws, saying how to run the suite instead.
 *  `binary` is another copy of the packaged tree's launcher, for a spec
 *  that ships the app a frontend of its own (splash-stuck.spec.ts).
 *  `switches` go on the command line after testLaunchSwitches, which
 *  they cannot take away: a spec that runs the app the way a machine
 *  without GPU acceleration does passes `--disable-gpu`
 *  (reveal-without-frames.spec.ts). The refusing proxy's switch goes
 *  last, so a spec's own `--proxy-server` cannot replace it. Other
 *  proxy switches would still change it (`--no-proxy-server`,
 *  `--proxy-pac-url`, `--proxy-auto-detect`, `--proxy-bypass-list`),
 *  and no spec passes one.
 *  `profile` is the scratch directory the spec made for this launch
 *  (its HOME or XDG directories): it is removed, that path alone, once
 *  the app has exited, and again once its backend has had time to stop,
 *  or at once if the launch never starts. A worker killed before its
 *  app exits leaves the profile behind. Every launch is guarded: a
 *  content security policy violation, an uncaught renderer error or a
 *  stale Svelte read the test did not declare fails it
 *  (./policy-guard.ts).
 *  `keepProfile` keeps the profile when the app exits, and when the
 *  launch never starts: a spec that reads the profile after its app has
 *  exited (settings-close.spec.ts), or launches the app again on it
 *  (flags/video_sources_relaunch.spec.ts), removes it itself, with
 *  removeAfterExit once its last app has gone. A boot stall still puts
 *  the profile back as the spec left it before the relaunch.
 *
 *  `flagsFile` is the test run's flags file (`ANI_GUI_TEST_FLAGS_FILE`,
 *  which flags-file.ts writes) and the only way to name one: a value in
 *  `env`, inherited from the shell that runs the suite or not, is
 *  dropped, so a launch without it runs with the defaults.
 *  `onboardingVersion` is, the same way, the only way to name the
 *  release the backend counts the feature tips at, and
 *  `onboardingRegistry` the registry it reads them from in place of the
 *  shipped one (tests/fixtures/onboarding). `flagOverrides` is, the
 *  same way, the only way to have the test run read the profile's
 *  Debug page flag overrides (`ANI_GUI_TEST_FLAG_OVERRIDES`); without
 *  it a launch reads none. `videoSites` is, the same way, the only way
 *  to stand the video sources' sites in with a spec's own servers
 *  (`ANI_GUI_TEST_VIDEO_SITES`, the value video-sites.ts's servers
 *  hand over); without it a launch asks the real sites, which the
 *  refusing proxy turns away. `anilist` is, the same way, the only way
 *  to stand AniList in with a spec's own server
 *  (`ANI_GUI_TEST_ANILIST`, the origin anilist-stand-in.ts's server
 *  hands over); without it a launch asks AniList itself, which the
 *  refusing proxy turns away too.
 *
 *  A launch whose app hits CI's boot stall (lib/cold-launch.cjs: the
 *  backend ready, the splash stuck without ever having painted, the
 *  first page never committed) is abandoned while Playwright's launch
 *  is still blocked on it, about 16 s in, and made once more, on the
 *  profile put back as it was before the first attempt; the stall is
 *  reported on the test's stderr and in its report, and, the moment
 *  the stall is seen, the test gets the time the stalled attempt took
 *  and the most its abandon can take on top of its timeout. A second
 *  stall fails the launch, as does a stall on a launch that names no
 *  `profile`, which leaves the helper nothing to start afresh, and a
 *  stall seen after the test's timeout, which a launch started less
 *  than about 16 s before it meets, or after the test was torn down
 *  (policy-guard.ts tornDown). Every other launch failure fails it as
 *  it came.
 *
 *  The launch is under way until it settles, and the teardown of the
 *  test it runs in waits for it, for a while (policy-guard.ts
 *  stopsItsApps): an app it hands over after its test's body has ended
 *  is stopped too. Being waited for handles its failure as well, so a
 *  caller that drops the promise is not told of one (the torn-down
 *  specs drop theirs on purpose). A launch asked for while the current
 *  test has been torn down rejects at once, its profile removed: the
 *  body of a test the worker stopped goes on running, and an app
 *  started now would be recorded after the teardown had stopped the
 *  test's apps. The test asked is Playwright's current one, so a body
 *  still running once its test has stopped being current is not
 *  refused; its worker is exiting by then, and Playwright kills what it
 *  launched as it does. */
export function launchPackagedApp(...args: Parameters<typeof launchNow>): Promise<ElectronApplication> {
	const [, options = {}] = args;
	const info = runningTest();
	if (info && tornDown(info)) {
		if (options.profile && !options.keepProfile) removeScratch(options.profile);
		return Promise.reject(new Error('not launched: its test had been torn down (policy-guard.ts tornDown)'));
	}
	const launch = launchNow(...args);
	recordLaunchUnderWay(launch, options.binary ?? packagedBinary);
	return launch;
}

/** launchPackagedApp's launch, recorded there as under way. */
async function launchNow(
	env: NonNullable<Parameters<typeof _electron.launch>[0]>['env'],
	{
		binary = packagedBinary,
		profile,
		flagsFile,
		onboardingVersion,
		onboardingRegistry,
		flagOverrides,
		videoSites,
		anilist,
		switches = [],
		cwd,
		keepProfile = false
	}: {
		binary?: string;
		profile?: string;
		keepProfile?: boolean;
		flagsFile?: string;
		onboardingVersion?: string;
		onboardingRegistry?: string;
		flagOverrides?: boolean;
		videoSites?: string;
		anilist?: string;
		switches?: readonly string[];
		/** The directory the app is started in; the runner's own when unset. */
		cwd?: string;
	} = {}
): Promise<ElectronApplication> {
	const refusal = launchRefusal(env ?? {});
	// The profile removed with this launch: none when the spec keeps it.
	const scratch = keepProfile ? undefined : profile;
	if (refusal) {
		if (scratch) removeScratch(scratch);
		throw new Error(refusal);
	}
	// The launcher script execs the binary beside it in the same process;
	// resolved before the launch, so a launched app is always recorded.
	const exe = fs.realpathSync(`${binary}.bin`);
	const options = {
		executablePath: binary,
		args: [...testLaunchSwitches, ...switches],
		cwd
	};
	const environment = {
		env,
		flagsFile,
		onboardingVersion,
		onboardingRegistry,
		flagOverrides,
		videoSites,
		anilist
	};
	// The profile as the spec left it, for a relaunch after a boot stall
	// to start from.
	const seed = profile ? seedOf(profile) : null;
	const info = runningTest();
	let started = Date.now();
	let launch: { app: ElectronApplication; proxy: Awaited<ReturnType<typeof refusingProxy>> };
	try {
		launch = await retryBootStall(
			() => {
				started = Date.now();
				return launchWatched(binary, exe, options, environment, () => allowForStall(info, Date.now() - started));
			},
			{
				onRetry: async (stall: BootStall) => {
					const unlaunched = (why: string) => new Error(`${stall.message}; not launched again: ${why}`, { cause: stall });
					const refusal = () =>
						relaunchRefusal({
							profile: Boolean(profile),
							status: info?.status,
							ended: info ? tornDown(info) : false
						});
					const before = refusal();
					if (before || !profile) throw unlaunched(before ?? 'no profile');
					try {
						startAfresh(profile, seed);
					} catch (err) {
						throw unlaunched(err instanceof Error ? err.message : String(err));
					}
					await announceRelaunch(stall, info, Date.now() - started);
					// The report's attachment is waited on, and the test can be
					// torn down meanwhile.
					const after = refusal();
					if (after) throw unlaunched(after);
				}
			}
		);
	} catch (err) {
		if (scratch) removeScratch(scratch);
		throw err;
	} finally {
		if (typeof seed === 'string') removeScratch(seed);
	}
	const { app, proxy } = launch;
	app.process().once('exit', () => {
		proxy.close();
		if (scratch) removeAfterExit(scratch);
	});
	launched.set(app, { child: app.process(), exe });
	// Every launch ends through stopApp by the end of its test, or the
	// test fails and its teardown stops the app (policy-guard.ts).
	recordLaunch({
		name: `app pid ${app.process().pid ?? '?'}`,
		stopping: () => stops.get(app),
		running: () => endOf(app) === null,
		stop: () => stopApp(app)
	});
	// Kept for the report of a test that fails (policy-guard.ts appOutput),
	// from the app's spawn on (readSpawnsFromTheStart). An app whose
	// spawn was not seen is read from now, and its record says so.
	if (!readFromSpawn.has(app.process())) {
		recordAppOutput(app.process(), {
			since: 'its output from the moment the launch resolved: its spawn was not seen'
		});
	}
	refused.set(app, proxy.seen);
	guardPolicy(app);
	return app;
}

/** One launch through Playwright's driver, behind a refusing proxy of
 *  its own (which is the app's once the launch resolves, and closed
 *  here otherwise), its app's output watched for the boot stall while
 *  the launch is pending (lib/cold-launch.cjs watchLaunch): a launch
 *  whose app shows it is abandoned, the app stopped and whatever
 *  writes to its profile waited for, and rejects with a BootStall. An
 *  app whose spawn goes unseen is not watched, and its launch runs as
 *  it did before the watch. */
async function launchWatched(
	binary: string,
	exe: string,
	options: { executablePath: string; args: string[]; cwd?: string },
	{
		env,
		...named
	}: {
		env: Parameters<typeof appEnv>[0];
		flagsFile?: string;
		onboardingVersion?: string;
		onboardingRegistry?: string;
		flagOverrides?: boolean;
		videoSites?: string;
		anilist?: string;
	},
	onStall: () => void
): Promise<{ app: ElectronApplication; proxy: Awaited<ReturnType<typeof refusingProxy>> }> {
	// Whatever a spec stubs, the app reaches no host beyond this
	// machine: its proxy refuses every connection, and says which it
	// refused (outboundAttempts). The backend gets it through the
	// environment, set after the spec's, so no spec's environment can
	// lift it; Chromium also gets it on its command line, after the
	// spec's switches.
	const proxy = await refusingProxy();
	readSpawnsFromTheStart();
	const seen: { child: ChildProcess | null; output: () => string } = { child: null, output: () => '' };
	const listeners = new Set<() => void>();
	const wrote = () => {
		for (const listener of [...listeners]) listener();
	};
	spawnWatchers.set(proxy.origin, (child, output) => {
		seen.child = child;
		seen.output = output;
		child.stdout?.on('data', wrote);
		child.stderr?.on('data', wrote);
	});
	launching.set(binary, (launching.get(binary) ?? 0) + 1);
	try {
		const app = await watchLaunch({
			launch: () =>
				_electron.launch({
					...options,
					args: [...options.args, ...proxySwitches(proxy.origin)],
					env: appEnv(env, { proxyOrigin: proxy.origin, ...named })
				}),
			output: () => seen.output(),
			onOutput: (listener: () => void) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			onStall,
			abandon: () => abandonStalled(seen.child, exe),
			discard: (late: ElectronApplication) => late.close()
		});
		return { app, proxy };
	} catch (err) {
		proxy.close();
		throw err;
	} finally {
		spawnWatchers.delete(proxy.origin);
		seen.child?.stdout?.off('data', wrote);
		seen.child?.stderr?.off('data', wrote);
		const left = (launching.get(binary) ?? 1) - 1;
		if (left > 0) launching.set(binary, left);
		else launching.delete(binary);
	}
}

/** Kills the app of a launch abandoned on the boot stall outright,
 *  through its own process group (lib/own-group.cjs, which signals it
 *  only while it is provably the app's), and waits for every group that
 *  can write to its profile to empty (profileWriters), so a relaunch
 *  starts on a profile nothing else touches.
 *
 *  The app is never asked to quit. A quit closes its windows first, so
 *  the pages Playwright's launch is still waiting on detach and the
 *  launch goes on, against a main process on its way out: Playwright
 *  then asks that process for its `electron` module from an event
 *  listener of its own, and when the process has gone too far to answer
 *  ("Cannot find context with specified id"), that failure is an
 *  unhandled rejection no caller here can catch. The test worker fails
 *  the test on it and stops, tearing the test down while its body is
 *  still abandoning the launch, and the relaunch then starts from what
 *  the teardown removed (CI run 52770688188: a spawn of boot-stall.spec's
 *  own copy of the packaged tree, ENOENT). Killed while the launch is
 *  still waiting on its pages, before it has asked the main process for
 *  anything, the main process answers nothing more: Playwright's
 *  listener never fires, and the launch fails to its own caller, which
 *  watchLaunch waits on (lib/cold-launch.cjs).
 *
 *  The profile's writers can be read only while the app's main process
 *  is unreaped: an app that had already exited and been reaped (its
 *  first-show deadline failed the boot before the stall was seen) leaves
 *  its backend's group unknown, and fails the launch rather than
 *  relaunch beside a backend that may still be writing. An app found
 *  gone however the kill ended will do — Playwright kills the group
 *  itself when its launch fails as the app goes, and the stop can then
 *  report a signal it did not send. An app still running, or a writer
 *  still running past BACKEND_STOP_MS, fails the launch. */
async function abandonStalled(child: ChildProcess | null, exe: string): Promise<void> {
	if (!child?.pid) return;
	if (child.exitCode !== null || child.signalCode !== null) {
		throw new Error('the app had already exited, so what writes to its profile could not be found');
	}
	const writers = profileWriters(child.pid);
	try {
		await stopOwnGroup(child, { exe, quit: false, killMs: 2000 });
	} catch (err) {
		if (child.exitCode === null && child.signalCode === null) throw err;
	}
	const left = await groupsLeft(writers);
	if (left.length > 0) {
		throw new Error(`process groups ${left.join(', ')} still running ${BACKEND_STOP_MS} ms after the stalled app was stopped`);
	}
}

/** A copy, under the system's temporary directory, of the profile `dir`
 *  as it stands before a launch; null when there is no such directory
 *  yet; or the error that kept the copy from being made, which only a
 *  relaunch needs to report. */
function seedOf(dir: string): string | null | Error {
	if (!fs.existsSync(dir)) return null;
	let seed: string | null = null;
	try {
		seed = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-profile-seed-'));
		fs.cpSync(dir, seed, { recursive: true, verbatimSymlinks: true });
		return seed;
	} catch (err) {
		if (seed) removeScratch(seed);
		return err instanceof Error ? err : new Error(String(err));
	}
}

/** Puts the profile `dir` back as `seed` (seedOf) holds it, for a
 *  relaunch to start from what the spec left there and nothing the
 *  abandoned launch wrote. */
function startAfresh(dir: string, seed: string | null | Error): void {
	if (seed instanceof Error) {
		throw new Error(`no copy of the profile ${dir} could be kept to start afresh from: ${seed.message}`);
	}
	fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	if (seed) fs.cpSync(seed, dir, { recursive: true, verbatimSymlinks: true });
}

/** How many of a stalled launch's last lines go to the test's stderr,
 *  as a failing test's app output does (policy-guard.ts); the whole of
 *  it is attached to the test. */
const STALL_PRINTED_LINES = 150;

/** The test Playwright has current, or null where it has none (a
 *  worker fixture, global setup). A beforeAll runs with its first
 *  test's. */
function runningTest(): ReturnType<typeof test.info> | null {
	try {
		return test.info();
	} catch {
		return null;
	}
}

/** About the longest the abandon of a stalled launch and the relaunch's
 *  preparation can take: the kill's wait (abandonStalled's
 *  stopOwnGroup), the wait for its profile's writers, the wait for
 *  Playwright's launch to settle (lib/cold-launch.cjs), and a margin for
 *  the polls between them and putting the profile back. */
const ABANDON_MS = 2_000 + BACKEND_STOP_MS + 5_000 + 2_000;

/** Gives the test `info` the time a stalled launch has taken so far
 *  (`elapsedMs`) and the most its abandon can take on top of its
 *  timeout, as soon as the stall is seen: the relaunch gets the budget
 *  the test was written for. A test that timed out or was interrupted
 *  before the stall was seen has ended, and is not given more. */
function allowForStall(info: ReturnType<typeof test.info> | null, elapsedMs: number): void {
	if (!info || info.timeout === 0 || relaunchRefusal({ profile: true, status: info.status, ended: tornDown(info) })) {
		return;
	}
	info.setTimeout(info.timeout + elapsedMs + ABANDON_MS);
}

/** Says, loudly, that a launch was abandoned on the boot stall `stall`
 *  after `elapsedMs` and is being made again: on the test's stderr,
 *  which the CI log shows whether the test passes or not, with the
 *  abandoned launch's output; as an annotation on the test `info`, with
 *  that output attached, in the HTML report. */
async function announceRelaunch(
	stall: BootStall,
	info: ReturnType<typeof test.info> | null,
	elapsedMs: number
): Promise<void> {
	const seconds = (elapsedMs / 1000).toFixed(1);
	const said = `${stall.message}; abandoned after ${seconds} s, launched once more on a fresh copy of its profile`;
	const shown = stall.record.split('\n').slice(-STALL_PRINTED_LINES).join('\n');
	process.stderr.write(
		`\n══ BOOT STALL ══ ${said}\n── the stalled launch's app output ──\n${shown}\n══ end of the stalled launch ══\n`
	);
	if (!info) return; // outside a test: nothing to annotate
	info.annotations.push({ type: 'boot stall', description: said });
	await info.attach('stalled launch: app output', { body: stall.record, contentType: 'text/plain' });
}

/** Launch the packaged app as a plain child process, not through
 *  Playwright's driver, for a spec that has to own what the app's
 *  stdout and stderr lead to (terminal-closed.spec.ts): the driver
 *  keeps both as pipes it reads itself. Otherwise the same launch as
 *  launchPackagedApp — the display refusal, testLaunchSwitches, the
 *  refusing proxy and a test run's environment (lib/e2e-launch-env.cjs,
 *  which drops a flags file the shell left set; this launch names
 *  none) — and the same policy guard, over the child's stdout and
 *  stderr where they are pipes (the driver's page listeners need
 *  Playwright attached, which it is not).
 *
 *  `via` is a program to start the app under, which gets the app's
 *  command line as its arguments (a terminal of its own:
 *  e2e/fixtures/terminal/on-a-terminal.py), or a program that prints
 *  that command line in the app's place and exits at once, starting
 *  nothing (e2e/fixtures/command-line/print-command-line.cjs, which
 *  needs no stop at the worker's exit). The child — the app, or
 *  that program — leads a process group of its own, as it does under
 *  Playwright's driver, and is stopped the way lib/own-group.cjs
 *  stops one: what it leaves in its group is killed in the turn its
 *  exit is reported. If the test worker exits first, an app started
 *  directly has its group killed then, while it is still unreaped. A
 *  program started `via` the terminal fixture leads the terminal's
 *  session, outside the worker's group, and the fixture kills its group
 *  itself once the worker's exit closes the fixture's stdin. That
 *  program is the launcher, and the app runs off the terminal as its
 *  child, in a session of its own (lib/linux-launcher.cjs): the
 *  fixture's kill ends the launcher, and the app gets the SIGTERM the
 *  launcher arranged for that where setpriv can (`--pdeathsig`). The
 *  spec removes its profile itself (removeAfterExit), once it has
 *  looked at it. */
export async function spawnPackagedApp(
	env: NodeJS.ProcessEnv,
	{ stdio, via = [] }: { stdio: StdioOptions; via?: string[] }
): Promise<ChildProcess> {
	const refusal = launchRefusal(env);
	if (refusal) throw new Error(refusal);
	const proxy = await refusingProxy();
	const command = [...via, packagedBinary, ...testLaunchSwitches, ...proxySwitches(proxy.origin)];
	let child: ChildProcess;
	try {
		child = unwrappedSpawn(command[0], command.slice(1), {
			env: appEnv(env, { proxyOrigin: proxy.origin }),
			stdio,
			detached: true
		});
	} catch (err) {
		proxy.close();
		throw err;
	}
	const killGroup = () => {
		if (!child.pid) return;
		try {
			process.kill(-child.pid, 'SIGKILL');
		} catch {
			/* nothing left in the group */
		}
	};
	const onWorkerExit = () => {
		if (child.exitCode === null && child.signalCode === null) killGroup();
	};
	if (via.length === 0) process.once('exit', onWorkerExit);
	child.once('exit', () => {
		// The reap's own turn: the group id is still the child's.
		killGroup();
		process.removeListener('exit', onWorkerExit);
		proxy.close();
	});
	child.once('error', () => {
		// A spawn that failed: no process, and no exit to come.
		if (child.pid !== undefined) return;
		process.removeListener('exit', onWorkerExit);
		proxy.close();
	});
	guardOutput([child.stdout, child.stderr]);
	// Under `via`, the child is that program, not the app.
	recordAppOutput(child, via.length ? { name: `${path.basename(via[via.length - 1])} (started with the app's command line)` } : {});
	return child;
}

/** Every connection the launched app tried to open to a host beyond
 *  this machine, as `CONNECT host:port` or `GET http://…`, in the
 *  order it tried them, the backend's and Chromium's alike: the backend
 *  reads the proxy variables, and Chromium is handed the proxy on its
 *  command line as well (lib/e2e-launch-env.cjs, `proxySwitches`). */
export function outboundAttempts(app: ElectronApplication): string[] {
	const seen = refused.get(app);
	if (!seen) throw new Error('outboundAttempts: not an app launchPackagedApp started');
	return [...seen];
}

const refused = new WeakMap<ElectronApplication, string[]>();

/** The process each launch started, recorded as it starts: Playwright
 *  stops answering `app.process()` once the app is closed, and stopApp
 *  must still tell an exited app from a running one then. */
const launched = new WeakMap<ElectronApplication, { child: ChildProcess; exe: string }>();

/** Stop an app this suite launched, and nothing else: SIGTERM to its
 *  main process alone, which quits it as a user's kill would, SIGKILL to
 *  the process group Playwright created for it if it is still there
 *  after `termMs`, and only while that group is provably the app's —
 *  the main process unreaped, leading its group, running the binary it
 *  was launched from (lib/own-group.cjs). An app that ends by a signal
 *  the stop did not send crashed as it quit, or, before the stop,
 *  crashed or was killed from outside it, and the stop throws. Then
 *  Playwright's close, which settles once the process has gone,
 *  whatever the stop did. An app that has already exited is closed without a signal.
 *
 *  The backend is not in that group. It stops itself once the app's end
 *  of its stdin closes (lib/backend-spawn.cjs), and nothing here
 *  signals it.
 *
 *  An app is stopped once: a later call, from the spec or from the
 *  teardown of a test that timed out while the spec was still running
 *  (policy-guard.ts), settles with the first. Two stops at once would
 *  each count only the signals it sent itself, and the one that sent
 *  none would report the other's SIGTERM as a kill from outside. */
export function stopApp(
	app: ElectronApplication,
	{ termMs = 5000, killMs = 5000 }: { termMs?: number; killMs?: number } = {}
): Promise<void> {
	const record = launched.get(app);
	if (!record) return Promise.reject(new Error('stopApp: not an app launchPackagedApp started'));
	let stop = stops.get(app);
	if (!stop) {
		stop = stopOnce(app, record, { termMs, killMs });
		stops.set(app, stop);
	}
	return stop;
}

/** The stop of each app stopApp has been asked to stop. */
const stops = new WeakMap<ElectronApplication, Promise<void>>();

async function stopOnce(
	app: ElectronApplication,
	{ child, exe }: { child: ChildProcess; exe: string },
	{ termMs, killMs }: { termMs: number; killMs: number }
): Promise<void> {
	try {
		await stopOwnGroup(child, { exe, termMs, killMs });
	} finally {
		// Playwright's close signals nothing: it asks the app to quit and
		// waits for the process to go. A stop that refused to signal still
		// releases Playwright's side, and the refusal is what the spec
		// reports.
		await app.close();
	}
}

/** stopApp for the cold-launch retry's cleanup (lib/cold-launch.cjs),
 *  whose budget is five seconds before the relaunch goes ahead: both
 *  waits are kept inside it. */
export function stopDeadApp(app: ElectronApplication): Promise<void> {
	return stopApp(app, { termMs: 1500, killMs: 2000 });
}

/** What the launch's splash went through (lib/splash.cjs). A test run
 *  starts fast enough that the splash has come and gone before a spec
 *  can look at the app's windows, so the main process's own record is
 *  read instead. */
export function splashState(app: ElectronApplication): Promise<Record<string, boolean | string | number>> {
	return app.evaluate(() => {
		const main = (process as unknown as { mainModule: NodeJS.Module }).mainModule;
		return main.require('./lib/splash.cjs').lastSplashState();
	});
}

/** Whether `page` is the splash rather than the app's window: the main
 *  process marks the splash's BrowserWindow (lib/splash.cjs). */
async function isSplash(app: ElectronApplication, page: Page): Promise<boolean> {
	const win = await app.browserWindow(page);
	return win.evaluate((w) => (w as unknown as Record<string, unknown>).aniGuiSplash === true);
}

/** How the app ended, or null while it runs: `exited with code N` or
 *  `was ended by SIGNAL`. Read from the process the launch recorded,
 *  which still answers once Playwright has closed the app. */
function endOf(app: ElectronApplication): string | null {
	const child = launched.get(app)?.child ?? app.process();
	if (child.exitCode !== null) return `exited with code ${child.exitCode}`;
	if (child.signalCode !== null) return `was ended by ${child.signalCode}`;
	return null;
}

/** The splash's page, while it is up: a launch whose first page is
 *  late keeps it on screen long enough to look at (splash-stuck.spec.ts).
 *  An app that has exited has no splash to come, and the wait fails at
 *  once, saying how the app ended. */
export async function splashWindow(app: ElectronApplication, timeoutMs = 30_000): Promise<Page> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const ended = endOf(app);
		if (ended) throw new Error(`no splash: the app ${ended}`);
		for (const page of app.windows()) {
			if (page.isClosed()) continue;
			if (await isSplash(app, page).catch(() => false)) return page;
		}
		if (Date.now() > deadline) throw new Error(`no splash within ${timeoutMs} ms`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** The app's window — not the splash, which opens first and closes
 *  once the app's window shows. Specs use this where they would use
 *  Playwright's first-window accessor, which would hand them the splash. Polls the
 *  open windows rather than waiting on the `window` event, which a
 *  window opened during the first scan would slip past; a page that
 *  closes while it is checked is the splash going away. An app that
 *  has exited — a failed boot, a crash — has no window to come, and
 *  the wait fails at once, saying how the app ended, rather than at
 *  its bound.
 *
 *  The window is handed over once its page's router is listening for
 *  link clicks (routerListening), and so is every document a spec
 *  loads in it later through `goto`, `reload`, `goBack` or
 *  `goForward`: each of those resolves only once the document it
 *  leaves the window on has a listening router, when that document is
 *  the app's. A link a spec follows at once then moves within the
 *  app's document, as a reader's click does, instead of loading the
 *  page from scratch and replacing the document under the spec. */
export async function appWindow(app: ElectronApplication, timeoutMs = 60_000): Promise<Page> {
	const deadline = Date.now() + timeoutMs;
	for (;;) {
		const ended = endOf(app);
		if (ended) throw new Error(`no app window: the app ${ended}`);
		for (const page of app.windows()) {
			if (page.isClosed()) continue;
			const splash = await isSplash(app, page).catch(() => true);
			if (splash) continue;
			waitForRouterOnLoads(app, page);
			await routerListening(app, page, { deadline, firstPage: { timeoutMs } });
			return page;
		}
		if (Date.now() > deadline) throw new Error(`no app window within ${timeoutMs} ms`);
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** The mark the app's document carries once its router listens for
 *  link clicks (frontend/src/lib/router-ready.ts). */
export const ROUTER_READY_ATTRIBUTE = 'data-router-ready';

/** How long a document a spec loaded gets for its router to start, far
 *  above the second or so it takes. A test whose own timeout comes
 *  first ends at that timeout instead. */
const ROUTER_WAIT_MS = 20_000;

/** Whether `url` is one of the app's own pages, which the router runs. */
function isAppPage(url: string): boolean {
	return url.startsWith('app://');
}

/** Resolve once the document `page` shows has a router listening for
 *  link clicks: the app's document carries the mark ($lib/router-ready).
 *  A document that is not the app's has no router to wait for — unless
 *  this is the window's first page (`firstPage`, for appWindow, whose
 *  bound it names), which is the app's once it has committed, so the
 *  wait goes on through the empty document before it.
 *
 *  An app that ends fails the wait at once, saying how it ended. A
 *  window that closes fails it with Playwright's own closed-target
 *  error, which the cold-launch retry recognises (lib/cold-launch.cjs)
 *  as it did when a spec's next call met the closed window. Any other
 *  error is a document being replaced, and the mark is asked for again. */
async function routerListening(
	app: ElectronApplication,
	page: Page,
	{ deadline, firstPage }: { deadline: number; firstPage?: { timeoutMs: number } }
): Promise<void> {
	const ask = () =>
		page
			.evaluate((name) => document.documentElement.hasAttribute(name), ROUTER_READY_ATTRIBUTE)
			.catch((err: unknown) => {
				if (isClosedTargetError(err)) throw err;
				return false;
			});
	for (;;) {
		const ended = endOf(app);
		if (ended) throw new Error(`${firstPage ? 'no app window' : 'no router'}: the app ${ended}`);
		// A closed page throws the closed-target error from here.
		if (page.isClosed()) await ask();
		const url = page.url();
		if (!isAppPage(url) && !firstPage) return;
		if (isAppPage(url) && (await ask())) return;
		if (Date.now() > deadline) {
			throw new Error(
				!isAppPage(url) && firstPage
					? `no app page within ${firstPage.timeoutMs} ms: the app's window is still on ${url || 'no document'}`
					: `the app's router was not listening for link clicks within ${firstPage ? `${firstPage.timeoutMs} ms of the launch's window wait` : `${ROUTER_WAIT_MS} ms`} (${url})`
			);
		}
		await new Promise((resolve) => setTimeout(resolve, 25));
	}
}

/** Resolve once the app's document in `page` has a listening router, for
 *  a spec that loads a document some way the page's own loads do not
 *  cover: the app reloading itself (a locale change), or a
 *  `location.assign`. Bounded by ROUTER_WAIT_MS. */
export function routerReady(app: ElectronApplication, page: Page): Promise<void> {
	return routerListening(app, page, { deadline: Date.now() + ROUTER_WAIT_MS });
}

/** The pages whose loads already wait for the router. */
const waitingOnLoads = new WeakSet<Page>();

/** Make `page`'s `goto`, `reload`, `goBack` and `goForward` resolve only
 *  once the document they leave it on has a listening router, when
 *  that document is the app's (routerListening). Each of them can load
 *  a document from scratch, and resolves at its load event or its
 *  DOMContentLoaded, either of which can come before the router starts.
 *  One that stays within the document finds the mark already there. */
function waitForRouterOnLoads(app: ElectronApplication, page: Page): void {
	if (waitingOnLoads.has(page)) return;
	waitingOnLoads.add(page);
	for (const name of ['goto', 'reload', 'goBack', 'goForward'] as const) {
		const load = (page[name] as (...args: unknown[]) => Promise<unknown>).bind(page);
		(page as unknown as Record<typeof name, (...args: unknown[]) => Promise<unknown>>)[name] = async (
			...args: unknown[]
		) => {
			const result = await load(...args);
			await routerListening(app, page, { deadline: Date.now() + ROUTER_WAIT_MS });
			return result;
		};
	}
}

/** `context.route`, tolerant of the splash closing while it is set.
 *  The route is installed on every open page, and the splash closes
 *  moments into a test run's boot — sometimes mid-install, which
 *  Playwright reports with its closed-target error although the
 *  context and the app's window are fine. A retry installs it on what
 *  is left; a context that is really gone fails every attempt, and the
 *  error then surfaces for the cold-launch retry to judge. */
export async function routeContext(
	context: BrowserContext,
	url: Parameters<BrowserContext['route']>[0],
	handler: Parameters<BrowserContext['route']>[1]
): Promise<void> {
	for (let attempt = 0; ; attempt += 1) {
		try {
			await context.route(url, handler);
			return;
		} catch (err) {
			const closed = String(err).includes('Target page, context or browser has been closed');
			if (!closed || attempt >= 3) throw err;
		}
	}
}

/** The backend's answer to Home's `POST /api/history/card-lines` for the
 *  rows `body` names (`commands/card_line.rs`): each card stands for its
 *  own row, or for the line its guessed play came from while both show
 *  as the same show, and offers its pill while that line is a guess or
 *  one the user named. */
export function cardLinesAnswer(body: unknown): Record<string, { line: string; correctable: boolean }> {
	type Row = { id: string; guessed_from?: string | null; show?: string | null; guess?: boolean; named?: boolean };
	const rows = ((body as { rows?: Row[] } | null)?.rows ?? []) as Row[];
	const lineOf = (shown: Row): Row => {
		const from = shown.guessed_from;
		if (!from || from === shown.id || !shown.guess || !shown.show) return shown;
		return rows.find((r) => r.id === from && r.show === shown.show) ?? shown;
	};
	return Object.fromEntries(
		rows.map((shown) => {
			const line = lineOf(shown);
			return [shown.id, { line: line.id, correctable: line.guess === true || line.named === true }];
		})
	);
}

/** Answers every backend API request that none of a spec's own stubs
 *  answers with a 501 (through the stub server, so behind the gate: a
 *  request without the launch's secret gets its 403), and records it
 *  as `METHOD /path`. Registered
 *  before the spec's stubs, since Playwright tries the most recently
 *  registered route first: this one sees only what they leave. A spec
 *  that claims its page runs on stubs asserts the record is empty; the
 *  request itself never reaches the backend. The first mount can ask
 *  while the stubs are still being set, so a spec that remounts its
 *  page hands the record to remountFirstPage, which forgets what the
 *  first mount sent.
 *
 *  It takes the app's window (appWindow), not the context, so that no
 *  route can be set before that window has been found. Setting a
 *  context route switches interception on for the pages Playwright has
 *  finished attaching. A window still attaching is left out: it looks
 *  for routes once, as it starts attaching, and is not told when a
 *  route set while it attaches switches interception on. A window
 *  that starts attaching before the first route and finishes after the
 *  last is never intercepted: every request it makes goes to the
 *  backend as if no route existed, and the remount's witness never
 *  arrives (remountFirstPage). Playwright lists a window only once it
 *  has finished attaching, so every route set after appWindow has
 *  returned it reaches it. */
export async function refuseUnstubbed(window: Page): Promise<string[]> {
	const unstubbed: string[] = [];
	await routeContext(window.context(), /^http:\/\/127\.0\.0\.1:\d+\/api\//, (r) => {
		const req = r.request();
		unstubbed.push(`${req.method()} ${new URL(req.url()).pathname}`);
		return answer(r, { status: 501, contentType: 'text/plain', body: 'unstubbed in this spec' });
	});
	return unstubbed;
}

/** Mounts the app's first page again, so every request it makes goes
 *  through the routes a spec has set since launch: the first mount asks
 *  before they are in place. A goto to the same URL would be a
 *  client-side no-op, hence the bounce through about:blank. `witness`
 *  is armed once the old page is gone and resolves when a stubbed
 *  request of the new mount arrives, the proof that the stubs are live.
 *  `forget`, a refuseUnstubbed record, is emptied at the same moment:
 *  what it holds then was sent by the first mount, which may have asked
 *  before the stub that answers it was set. */
export async function remountFirstPage(
	page: Page,
	witness: () => Promise<void>,
	{ forget }: { forget?: string[] } = {}
): Promise<void> {
	await page.waitForURL((u) => u.protocol !== 'about:');
	const first = page.url();
	// Settling is normally a second or two; bounded, so a request that
	// never answers does not hold the bounce for the full timeout.
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	forget?.splice(0);
	const live = witness();
	await page.goto(first, { waitUntil: 'domcontentloaded' });
	// The new mount asks within a fraction of a second. Bounded, so a
	// mount whose requests miss the stubs fails here saying so, rather
	// than as a bare test timeout with nothing pending — on a launch of
	// usual length; a launch slow enough can still reach the test's own
	// timeout first.
	let timer: ReturnType<typeof setTimeout> | undefined;
	const late = new Promise<never>((_, reject) => {
		timer = setTimeout(
			() =>
				reject(
					new Error(
						`remountFirstPage: no request of the remounted page reached its witness stub within ${REMOUNT_WITNESS_MS} ms`
					)
				),
			REMOUNT_WITNESS_MS
		);
	});
	try {
		await Promise.race([live, late]);
	} finally {
		clearTimeout(timer);
	}
}

/** How long remountFirstPage waits for the new mount's witness. */
const REMOUNT_WITNESS_MS = 10_000;
