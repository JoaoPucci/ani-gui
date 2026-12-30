/**
 * Every e2e test fails on a content security policy violation it did
 * not declare, on an error the renderer did not catch, and on a stale
 * Svelte read.
 *
 * The renderer runs under a policy (electron/lib/renderer-csp.cjs and
 * the bundle's <meta>), and a violation is silent to the user: a
 * poster that never loads, a stream that never attaches, a loader that
 * never moves. An uncaught error is as quiet: a page that threw in a
 * handler, or let a promise reject with nothing to hear it, looks the
 * same to a spec as one that worked, as long as what the spec asserts
 * was drawn before. So the suite listens for both on every launch:
 *
 *   - the app's own stdout and stderr, where the main process forwards
 *     every renderer console line (`console-message`). Chromium writes
 *     each refusal to the console, and each uncaught error as a line
 *     that opens with "Uncaught" ("Uncaught (in promise)" for a
 *     rejection), which the main process relays as an error line
 *     (lib/console-message.cjs). This path sees the first load too,
 *     before Playwright has attached anything to the page: it is read
 *     from the moment the app is spawned (guardSpawned, which the
 *     launch helper calls from the spawn itself, ./launch.ts),
 *     not from when Playwright's launch resolves, which can be minutes
 *     later when a page is slow to attach.
 *   - a `securitypolicyviolation` listener installed on every later
 *     document, which reports through the console as well;
 *   - the page's console and its uncaught errors (`pageerror`, which
 *     a refused `eval`'s EvalError reaches too).
 *
 * A stale read is Svelte's `derived_inert` warning: a page read a
 * `$derived` whose component (or the block holding it) was already
 * destroyed or on its way out, and was handed the value from before.
 * Whatever it decided from that value went by a page that is no longer
 * there. The packaged build writes only the warning's address
 * (https://svelte.dev/e/derived_inert), which the main process relays
 * as a `[renderer:warning]` line; a development build writes the
 * warning's name and words on lines before the address. The address
 * is matched, on whichever line it lands. No other Svelte warning is.
 *
 * Specs import `test` and `expect` from here instead of
 * '@playwright/test'; the shared launch helper (./launch.ts) guards
 * every app it starts — through all three paths for a launch through
 * Playwright's driver, through its output alone for spawnPackagedApp's
 * plain child process, which Playwright does not attach to. After each
 * test, a line that matches none of the patterns the test declared
 * with `expectViolation` fails it. A test that declares some gets its
 * app's guard from `guardPolicy(app)`.
 *
 * An uncaught error is matched by the words Chromium writes, so one
 * the renderer catches and logs itself, with `console.error`, is not
 * reported: the page heard of that one. The main process relays the
 * console of the app's window alone (main.js, `console-message`), so
 * an error in another window (the splash) is heard only through
 * `pageerror`, which a launch through Playwright's driver has and
 * spawnPackagedApp's has not: there it is not seen.
 *
 * In the app's window, under the driver, one error is reported twice:
 * the relayed line ("Uncaught (in promise) TypeError: …") and the
 * `pageerror` ("Uncaught TypeError: …"). A pattern given to
 * `expectViolation` should match the message both carry, not a prefix
 * only one has.
 *
 * The same `test` fails a test that never hands an app it launched to
 * the launch helper's stopApp (the stopsItsApps fixture below).
 */
import { test as base, expect, type ElectronApplication, type TestInfo } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import { outputRecorder } from '../lib/app-output.cjs';

export { expect };

/** A line that reports a policy refusal, in any of the shapes above. */
const VIOLATION =
	/\[csp-violation\]|Content Security Policy|Content-Security-Policy|Refused to (load|connect|execute|apply|evaluate|frame|create|compile)/i;

/** A line that reports an error the renderer did not catch: the
 *  console's own words for one, as the main process relays it, or a
 *  `pageerror` as watchPage below records it. */
const UNCAUGHT = /\[(renderer:error|pageerror)\] Uncaught\b/;

/** A line that reports a stale Svelte read (`derived_inert`), in a
 *  packaged build's words or a development build's. */
const STALE_READ = /svelte\.dev\/e\/derived_inert\b/;

export interface PolicyGuard {
	/** Every reported line, a violation, an uncaught error or a stale
	 *  read, declared or not. */
	readonly seen: string[];
	/** Excuse the reported lines matching `pattern` for the rest of the
	 *  test. */
	expectViolation(pattern: RegExp): void;
	/** From when the app's output is read: its spawn, or — for a launch
	 *  whose spawn the launch helper did not see — the moment the launch
	 *  resolved, which misses what it wrote while it launched. */
	readonly readsFrom: 'spawn' | 'launch';
}

const guards: { guard: PolicyGuard; declared: RegExp[] }[] = [];
const byApp = new WeakMap<ElectronApplication, PolicyGuard>();

/** A guard for the rest of the current test, and the function that
 *  records a line in it when the line reports a violation, an uncaught
 *  error or a stale read. */
function newGuard(readsFrom: PolicyGuard['readsFrom']): {
	guard: PolicyGuard;
	note: (line: string) => void;
} {
	const seen: string[] = [];
	const declared: RegExp[] = [];
	const guard: PolicyGuard = {
		seen,
		expectViolation: (pattern) => declared.push(pattern),
		readsFrom
	};
	guards.push({ guard, declared });
	return {
		guard,
		note: (line) => {
			if (VIOLATION.test(line) || UNCAUGHT.test(line) || STALE_READ.test(line)) {
				seen.push(line.trim());
			}
		}
	};
}

/** Feed every line `streams` carry to `note`. */
function readLines(streams: (NodeJS.ReadableStream | null | undefined)[], note: (line: string) => void): void {
	for (const stream of streams) {
		let buf = '';
		stream?.on('data', (chunk: Buffer) => {
			buf += chunk.toString('utf8');
			let nl: number;
			while ((nl = buf.indexOf('\n')) >= 0) {
				note(buf.slice(0, nl));
				buf = buf.slice(nl + 1);
			}
		});
		// A last line the app printed with no newline after it.
		stream?.on('end', () => note(buf));
	}
}

/** Listen for violations, uncaught errors and stale reads in what
 *  `streams` carry — the stdout and stderr of an app Playwright's
 *  driver did not start — for the rest of the current test. */
export function guardOutput(streams: (NodeJS.ReadableStream | null | undefined)[]): PolicyGuard {
	const { guard, note } = newGuard('spawn');
	readLines(streams, note);
	return guard;
}

/** Guards made as their app was spawned, kept by the process itself,
 *  until guardPolicy takes each up for the app Playwright's launch
 *  hands over. Not by pid: a guard left by a launch that never resolved
 *  can then never be taken up by a later app given the same pid. */
const spawned = new WeakMap<ChildProcess, ReturnType<typeof newGuard>>();

/** Start reading `child`'s output for violations, uncaught errors and
 *  stale reads as it is spawned, before Playwright's launch of it has
 *  resolved (the launch helper calls this from the spawn itself,
 *  ./launch.ts). The guard counts in the current test from now on,
 *  whether or not the launch resolves; guardPolicy takes it up for the
 *  app. */
export function guardSpawned(child: ChildProcess): void {
	const made = newGuard('spawn');
	readLines([child.stdout, child.stderr], made.note);
	spawned.set(child, made);
}

/** Listen for violations, uncaught errors and stale reads on `app` for
 *  the rest of the current test; the same guard again for an app
 *  already guarded. The app's output is read by the guard made at its
 *  spawn (guardSpawned) when there is one, and otherwise from now on. */
export function guardPolicy(app: ElectronApplication): PolicyGuard {
	const known = byApp.get(app);
	if (known) return known;
	const proc = app.process();
	const early = spawned.get(proc);
	spawned.delete(proc);
	// A guard made at the spawn is already reading the app's output; the
	// page listeners below report into it too.
	const { guard, note } = early ?? newGuard('launch');
	if (!early) readLines([proc.stdout, proc.stderr], note);
	void app
		.context()
		.addInitScript(() => {
			document.addEventListener(
				'securitypolicyviolation',
				(e) =>
					console.error(
						'[csp-violation] ' +
							JSON.stringify({
								directive: e.effectiveDirective,
								blocked: e.blockedURI,
								source: e.sourceFile,
								line: e.lineNumber,
								disposition: e.disposition
							})
					),
				true
			);
		})
		.catch(() => {});
	const watchPage = (page: import('@playwright/test').Page) => {
		page.on('console', (msg) => note(msg.text()));
		page.on('pageerror', (err) => note(`[pageerror] Uncaught ${err.name}: ${err.message}`));
	};
	for (const page of app.windows()) watchPage(page);
	app.on('window', watchPage);
	byApp.set(app, guard);
	return guard;
}

/** Undeclared lines (violations, uncaught errors and stale reads)
 *  reported so far, across every guarded app. */
function undeclared(): string[] {
	return guards.flatMap(({ guard, declared }) =>
		guard.seen.filter((line) => !declared.some((p) => p.test(line)))
	);
}

/** What each app launched inside the current test said, and how it
 *  ended (lib/app-output.cjs). An app launched in a hook outside any
 *  test (a beforeAll) is not kept: no spec launches one there. */
const outputs: ReturnType<typeof outputRecorder>[] = [];

/** How many of a record's last lines a failing test prints to its
 *  stderr, which the list reporter shows in full in the CI log; the
 *  whole record goes in the HTML report. The list reporter cuts an
 *  attachment it prints to its first 300 characters, which would show
 *  the oldest lines and not the ones near the app's end. */
const PRINTED_LINES = 150;

/** Keep what `child` — a process the shared launch helper started —
 *  writes to its stdout and stderr, and how it ends, for the report of
 *  the current test should it fail (the appOutput fixture below).
 *  `name` says what the process is (the app, or the program it was
 *  started under); `since` says from when on its output was read, for
 *  a child whose first lines went before it was handed over. A stream
 *  that is not a pipe this process reads is not seen, and the record
 *  says so. Returns what the record holds so far, as a report shows
 *  it, for the launch helper's watch of a launch still pending
 *  (./launch.ts). */
export function recordAppOutput(
	child: ChildProcess,
	{ name = 'app', since }: { name?: string; since?: string } = {}
): () => string {
	const unread = (['stdout', 'stderr'] as const).filter((stream) => !child[stream]);
	const notes = [since, ...unread.map((stream) => `${stream} not read`)].filter(Boolean);
	const record = outputRecorder(`${name} pid ${child.pid ?? '?'}${notes.length ? ` (${notes.join('; ')})` : ''}`);
	outputs.push(record);
	for (const stream of ['stdout', 'stderr'] as const) {
		child[stream]?.on('data', (chunk: Buffer) => record.feed(stream, chunk));
		child[stream]?.on('end', () => record.end(stream));
	}
	if (child.exitCode !== null || child.signalCode !== null) record.exited(child.exitCode, child.signalCode);
	child.once('exit', (code, signal) => record.exited(code, signal));
	// A spawn that failed emits this, and no exit.
	child.once('error', (err) => {
		if (child.pid === undefined) record.failed(err);
	});
	return () => record.text();
}

/** The record of each app launched so far in the current test, as its
 *  report would show it (app-output.spec.ts reads what they hold). */
export function appOutputs(): string[] {
	return outputs.map((record) => record.text());
}

/** An app the shared launch helper started in the current test: what to
 *  call it in a report, the stop stopApp is running or ran for it (none
 *  until stopApp is asked), whether its process is still running, and
 *  stopApp for it (./launch.ts). */
export interface Launch {
	readonly name: string;
	stopping(): Promise<void> | undefined;
	running(): boolean;
	stop(): Promise<void>;
}

/** The launches of the current test, in the order they were made. */
const launches: Launch[] = [];

/** Count `launch` in the current test, which then has to stop it
 *  through stopApp before it ends (stopsItsApps below). The launch
 *  helper calls this for every app its launch hands over. */
export function recordLaunch(launch: Launch): void {
	launches.push(launch);
}

/** Stop, through stopApp, every app launched so far in the current test
 *  that stopApp was never asked to stop, wait out every stop already
 *  under way, and forget every launch so far. Resolves with one line
 *  per app stopApp was never asked to stop, saying whether it was still
 *  running, and so was stopped now, or had already ended some other
 *  way, and what the stop said if it failed: none, when the test handed
 *  all its apps to stopApp itself. A stop already under way — one the
 *  cold-launch retry gave up waiting for (lib/cold-launch.cjs), or a
 *  timed-out test's own — is waited for, so no test starts beside the
 *  last one's apps; how it ends is its caller's to report. The
 *  stopsItsApps fixture's own check, and what its spec calls
 *  (stop-app-guard.spec.ts; tests/arch/e2e_policy_guard.sh keeps it
 *  to those two). */
export async function stopUnstoppedLaunches(): Promise<string[]> {
	const all = launches.splice(0);
	const left = all.filter((launch) => !launch.stopping());
	const lines: string[] = [];
	for (const launch of left) {
		const line = launch.running()
			? `${launch.name}: still running, stopped through stopApp now`
			: `${launch.name}: ended without stopApp`;
		try {
			await launch.stop();
			lines.push(line);
		} catch (err) {
			const why = err instanceof Error ? err.message : String(err);
			lines.push(`${line}; stopApp: ${why}`);
		}
	}
	// Every stop is under way by now, a late one a test started while
	// the stops above ran included.
	await Promise.allSettled(all.map((launch) => launch.stopping()));
	return lines;
}

/** The tests whose teardown has begun. */
const tornDownTests = new WeakSet<TestInfo>();

/** Whether the test `info` has been torn down: its body has ended, or
 *  been left running by a worker that stopped on an unhandled error,
 *  which fails the test and tears it down, its afterEach hooks first,
 *  with its status at 'failed', as a soft assertion leaves it. Read by
 *  the launch helper, which makes no relaunch for a test in that state
 *  (lib/cold-launch.cjs relaunchRefusal). Marked as the first fixture's
 *  teardown begins (stopsItsApps). */
export function tornDown(info: TestInfo): boolean {
	return tornDownTests.has(info);
}

/** The shared launch helper's launches still under way
 *  (launchPackagedApp), each until it settles, with the binary each
 *  launches. */
const underWay = new Map<Promise<unknown>, string>();

/** Records `launch`, one of launchPackagedApp's, of `binary`, as under
 *  way until it settles, for the teardown of the test it runs in to
 *  wait for (stopsItsApps). */
export function recordLaunchUnderWay(launch: Promise<unknown>, binary: string): void {
	underWay.set(launch, binary);
	const settled = () => underWay.delete(launch);
	launch.then(settled, settled);
}

/** How long a test's teardown waits for the launches still under way:
 *  usually long enough for a stalled one its body abandons to be killed
 *  and refused its relaunch (an abandon can take longer, its relaunch
 *  refused all the same, and is then named), short enough to leave the
 *  teardown's own window, at least the 30 s of a test's default
 *  timeout, room to stop what it hands over in the common case. */
const UNDER_WAY_MS = 20_000;

/** Waits up to `ms` for every launch under way to settle, and resolves
 *  with a line naming each still pending then, which is forgotten: no
 *  later teardown waits on it again. The stopsItsApps fixture's own
 *  wait, and what torn-down.spec.ts calls. */
export async function settleLaunchesUnderWay(ms: number): Promise<string[]> {
	const pending = [...underWay.keys()];
	if (pending.length === 0) return [];
	let timer: ReturnType<typeof setTimeout> | undefined;
	await Promise.race([
		Promise.allSettled(pending),
		new Promise((resolve) => {
			timer = setTimeout(resolve, ms);
		})
	]);
	clearTimeout(timer);
	const left = pending.filter((launch) => underWay.has(launch));
	const lines = left.map((launch) => `a launch of ${underWay.get(launch)} still under way ${ms} ms after its test ended`);
	for (const launch of left) underWay.delete(launch);
	return lines;
}

export const test = base.extend<{ policyGuard: void; appOutput: void; stopsItsApps: void }>({
	// A test that did not end as expected carries, in its report, what
	// each app it launched said and how that app ended: the main
	// process's record of the boot, the backend's log, an exit code or
	// a signal. Its error alone is often only what Playwright saw — an
	// app that quit on its own leaves "Execution context was destroyed"
	// and nothing about why.
	//
	// Declared before policyGuard on purpose: auto fixtures are torn down
	// in the reverse of their order here, so this one runs after the
	// policy guard's check and sees the test fail by it too.
	appOutput: [
		// eslint-disable-next-line no-empty-pattern
		async ({}, use, testInfo) => {
			outputs.length = 0;
			await use();
			const records = outputs.splice(0);
			if (testInfo.status === testInfo.expectedStatus) return;
			for (const [i, record] of records.entries()) {
				const title = `app output ${i + 1} of ${records.length}`;
				process.stderr.write(`\n── ${title} ──\n${record.text({ last: PRINTED_LINES })}\n`);
				await testInfo.attach(title, { body: record.text(), contentType: 'text/plain' });
			}
		},
		{ auto: true }
	],
	policyGuard: [
		// eslint-disable-next-line no-empty-pattern
		async ({}, use) => {
			guards.length = 0;
			await use();
			const lines = [...new Set(undeclared())];
			guards.length = 0;
			expect(
				lines,
				`content security policy violations, uncaught renderer errors or stale Svelte reads:\n${lines.join('\n')}`
			).toEqual([]);
		},
		{ auto: true }
	],
	// Every app a test launches through the shared helper ends through
	// stopApp (./launch.ts) before the test does. What that stop does and
	// Playwright's own `app.close()` does not:
	//
	//   - it is bounded wherever it may signal. `close` asks the app to
	//     quit and waits for its process with no bound of its own: an app
	//     that does not quit holds the test until its timeout, and goes
	//     on running. (stopApp ends with that same `close` too, which
	//     waits without a bound only when the stop itself failed.)
	//   - what the app leaves in its process group when it exits is
	//     killed in the turn its exit is reported (lib/own-group.cjs).
	//     `close` waits for the process and the pipes Playwright reads; a
	//     helper in the group that holds neither is not waited for.
	//   - an app that ends by a signal the stop did not send crashed as it
	//     quit, or was ended from outside it, and the stop throws. `close`
	//     reports nothing about how the app ended.
	//
	// The backend stops itself once the app's end of its stdin closes,
	// however the app ends; an app that goes on running keeps it running.
	//
	// A test that ends here with a launch stopApp was never asked to stop
	// fails, and the app, if it is still running, is stopped then,
	// through stopApp. One that has already ended is only reported: its
	// group can no longer be shown to be the app's, so nothing it left
	// there is signalled. That includes the app of a test that timed out
	// before its own stop had run: it used to run on until Playwright
	// retired the worker, which asks it to quit and kills its group if it
	// does not. A test that passed with an app it never stopped would,
	// with the suite on one worker, take it into every later test that
	// worker ran, and one that ended its app with `close` could do the
	// same with a helper left in the app's group.
	//
	// A spec may still call `app.close()` to watch the app quit by
	// itself, as keyring-unresponsive.spec.ts does to see its keyring
	// helper go with it, as long as stopApp follows.
	//
	// Run, not read: whether a spec's `x.close()` ends the app depends on
	// what `x` is — the app under any name it is given, its context,
	// whose close quits it as well — and a stub server's `close()` is
	// spelled the same way (AGENTS.md §2). What this does not see: the
	// children of spawnPackagedApp, which terminal-closed.spec.ts stops
	// itself (docs/testing.md); a launch that never handed its app over,
	// which Playwright's launch ends on its own failure; and an app
	// launched outside any test, in a beforeAll, which a test's fixture
	// does not run for, and whose launch is forgotten when the next test
	// starts. No spec launches one there.
	//
	// Declared after policyGuard, so torn down before it: what an app
	// says as it is stopped here is still read by the policy guard, and
	// a test failed here still has its apps' output in its report.
	// Declared last, so torn down first: the test reads as torn down
	// (tornDown) before any other fixture is, and before an afterAll
	// hook runs, and from then on the launch helper starts no launch for
	// it. The apps the test handed over are stopped first; then a launch
	// still under way is waited for, up to UNDER_WAY_MS, so nothing the
	// test set up is removed under it (a stalled one its body is
	// abandoning is refused its relaunch), and what it hands over is
	// stopped in turn. One still pending then fails the test, named.
	stopsItsApps: [
		// eslint-disable-next-line no-empty-pattern
		async ({}, use, testInfo) => {
			launches.length = 0;
			await use();
			tornDownTests.add(testInfo);
			const lines = await stopUnstoppedLaunches();
			const pending = await settleLaunchesUnderWay(UNDER_WAY_MS);
			lines.push(...(await stopUnstoppedLaunches()), ...pending);
			expect(
				lines,
				`apps this test launched and did not stop through stopApp (e2e/launch.ts):\n${lines.join('\n')}`
			).toEqual([]);
		},
		{ auto: true }
	]
});
