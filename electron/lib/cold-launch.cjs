// Retry harness for the e2e suites' Electron cold launch.
//
// A relaunch may absorb exactly two kinds of failure, each a death
// that carries no information about the code under test. Everything
// else — assertions, spawn errors, a boot that fails for any other
// reason — propagates untouched.
//
// The closed-target death (withColdLaunchRetry). The launch died,
// rarely, with Playwright's closed-target signature: the first window
// torn down underneath the about:blank bounce on a cold launch. The
// known cause was the app's: the bounce superseded a first page that
// had not finished loading, the boot treated the rejected loadURL as
// fatal and exited, and while the orphaned backend ran, this retry's
// close of the exited app never returned. lib/startup.cjs now keeps
// that window and stops the backend on a failed boot. The retry stays
// as a net for the same death.
//
// The boot stall (watchLaunch, retryBootStall). About one CI
// Playwright run in sixty lost one launch to it, on master and on
// branches alike; 3,658 local launches never showed it. The backend
// logs ready and the splash gets through its first two steps (backend,
// flags), then nothing renders: the splash never paints, the first
// page never commits, and the renderer never calls the backend.
// Playwright's launch waits for the app's pages to attach, so it
// blocks; at 120 s the app's own first-show deadline fails the boot and
// the app exits with code 1. Long before that, 16 s in, the splash goes
// stuck (lib/splash-stuck.cjs) without ever having painted, which no
// healthy launch does: on CI the splash paints within a second, and
// the stuck state of a first page that is merely late
// (splash-stuck.spec.ts) comes after a paint. So the launch helper
// watches the app's output while Playwright's launch is pending, and on
// the stall's signature (isBootStall) stops that app and launches once
// more on a fresh copy of the profile. A second stall fails the test.
// The retry is the test harness's alone: the app's deadline, the GPU
// and what any test asserts are untouched.

/** Whether an error is Playwright's closed-target signature. */
function isClosedTargetError(err) {
	const text = err && err.message ? err.message : String(err);
	return text.includes('Target page, context or browser has been closed');
}

/**
 * Run `attempt`; when it dies with the closed-target signature, run
 * `cleanup` (best-effort — a close racing the dead process is
 * expected, and so is one that never settles, which is abandoned
 * after `cleanupTimeoutMs`) and try again, up to `retries` extra
 * times. The last closed-target error surfaces once retries are
 * exhausted.
 */
async function withColdLaunchRetry(
	attempt,
	{ retries = 1, cleanup, cleanupTimeoutMs = 5000 } = {},
) {
	let lastErr;
	for (let i = 0; i <= retries; i += 1) {
		try {
			return await attempt(i);
		} catch (err) {
			if (!isClosedTargetError(err)) throw err;
			lastErr = err;
			if (cleanup) {
				let timer;
				try {
					await Promise.race([
						cleanup(err),
						new Promise((resolve) => {
							timer = setTimeout(resolve, cleanupTimeoutMs);
						}),
					]);
				} catch {
					// The dead app may already be gone; the retry is the point.
				} finally {
					clearTimeout(timer);
				}
			}
		}
	}
	throw lastErr;
}

// The app's own lines (lib/splash.cjs, lib/startup.cjs, main.js and the
// backend's start-up log), matched as text in what the app wrote.
const BACKEND_READY = 'ani-gui-backend ready';
const SPLASH_STEPS_BEFORE_THE_PAGE = ['[main] splash step 1,', '[main] splash step 2,'];
const SPLASH_STUCK = '[main] splash stuck: the page step is still pending';
const STARTUP_FAILED = '[main] startup failed:';
const FIRST_SHOW_DEADLINE = 'window did not reach ready-to-show within';
/** Lines any one of which shows the launch got further than the stall
 *  does, or failed some other way: the splash painted, or its page
 *  loaded, crashed or was lost; the page step landed; the first page
 *  rendered; a renderer said anything at all. */
const PAST_THE_STALL = [
	'[main] splash painted',
	'[main] splash shown without a paint',
	"[main] splash's page went",
	'[main] splash lost:',
	'[main] splash step 3,',
	"[main] app's first page rendered",
	'[renderer',
];

/**
 * Whether `output`, what an app has written so far, is the boot
 * stall's signature: the backend ready and the splash through steps 1
 * and 2; then the splash stuck or the first-show deadline failing the
 * boot; and nothing past the stall (PAST_THE_STALL) and no start-up
 * failure but the deadline's.
 */
function isBootStall(output) {
	const lines = String(output).split(/\r?\n/);
	const has = (marker) => lines.some((line) => line.includes(marker));
	if (!has(BACKEND_READY)) return false;
	if (!SPLASH_STEPS_BEFORE_THE_PAGE.every(has)) return false;
	if (PAST_THE_STALL.some(has)) return false;
	const failures = lines.filter((line) => line.includes(STARTUP_FAILED));
	if (failures.some((line) => !line.includes(FIRST_SHOW_DEADLINE))) return false;
	return has(SPLASH_STUCK) || failures.length > 0;
}

const STALL_WORDS =
	'the backend was ready, but the splash never painted and the first page never committed (lib/cold-launch.cjs)';

/** A launch abandoned on the boot stall: `output` is what its app had
 *  written when the stall was seen, the evidence isBootStall judged;
 *  `record` all it wrote until it was stopped, which a report shows.
 *  `again` once the one relaunch has stalled too. */
class BootStall extends Error {
	constructor(output, { again = false, record = output } = {}) {
		super(
			again
				? `the app's boot stalled again on its one relaunch: ${STALL_WORDS}`
				: `the app's boot stalled: ${STALL_WORDS}`,
		);
		this.name = 'BootStall';
		this.output = output;
		this.record = record;
		this.again = again;
	}
}

/** Resolves once `promise` has settled, however, or after `ms`. */
function settledWithin(promise, ms) {
	let timer;
	return Promise.race([
		promise.then(
			() => {},
			() => {},
		),
		new Promise((resolve) => {
			timer = setTimeout(resolve, ms);
		}),
	]).finally(() => clearTimeout(timer));
}

/**
 * One launch, its app's output watched for the boot stall while the
 * launch is pending. Resolves with what `launch` resolves with. When
 * the output shows the stall first, or the launch fails with the stall
 * in the output, `onStall` is told of it with that output, the app is
 * `abandon`ed (stopped, and whatever writes to its profile waited
 * for), the launch is given `settleMs` to settle — one that resolves
 * late is `discard`ed — and this rejects with a BootStall. An abandon that fails rejects with its error, which names
 * the stall: a stalled app left behind is not one to relaunch beside.
 * Any other failure of the launch rejects as it came. Once the launch
 * has resolved the output is no longer watched: an app that stalls
 * after it was handed over is the spec's to report.
 *
 *  - `launch()`: Playwright's launch.
 *  - `output()`: what the app has written so far.
 *  - `onOutput(listener)`: calls `listener` on each write; returns the
 *    function that stops it.
 */
async function watchLaunch({
	launch,
	output,
	onOutput,
	onStall = (_output) => {},
	abandon,
	discard = async (_app) => {},
	settleMs = 5000,
}) {
	let stop = () => {};
	const stalled = new Promise((resolve) => {
		const check = () => {
			if (isBootStall(output())) resolve({ stall: true });
		};
		stop = onOutput(check);
		check();
	});
	const pending = Promise.resolve().then(launch);
	let first;
	try {
		first = await Promise.race([pending.then((app) => ({ app })), stalled]);
	} catch (err) {
		if (!isBootStall(output())) throw err;
		first = { stall: true };
	} finally {
		stop();
	}
	if (!first.stall) return first.app;
	const seen = output();
	onStall(seen);
	try {
		await abandon();
	} catch (err) {
		const why = err && err.message ? err.message : String(err);
		throw new Error(`the app's boot stalled, and stopping it failed: ${why}`, { cause: err });
	}
	await settledWithin(pending.then(discard), settleMs);
	throw new BootStall(seen, { record: output() });
}

/**
 * Run `attempt(0)`; when it rejects with a BootStall, `onRetry(stall)`
 * (which reports the stall and readies a fresh profile, and whose own
 * failure ends the launch with it) and `attempt(1)`. A second stall
 * rejects with a BootStall that says so; any other failure, on either
 * attempt, rejects as it came.
 */
async function retryBootStall(attempt, { onRetry }) {
	try {
		return await attempt(0);
	} catch (err) {
		if (!(err instanceof BootStall)) throw err;
		await onRetry(err);
	}
	try {
		return await attempt(1);
	} catch (err) {
		if (!(err instanceof BootStall)) throw err;
		throw new BootStall(err.output, { again: true, record: err.record });
	}
}

/**
 * Why a launch abandoned on the boot stall may not be made again, or
 * null when it may: it names no `profile` to start afresh, or its
 * test's `status` (TestInfo's, undefined outside a test) says the test
 * has ended, by its timeout or an interruption (Ctrl-C, maxFailures),
 * or the test has been torn down (`ended`) whatever its status says. A
 * worker that stops on an unhandled error tears the test down while
 * its body is still running, and leaves the status at 'failed'. A test
 * a soft assertion failed is still running ('failed', not torn down),
 * and is relaunched: its own failure stands either way.
 */
function relaunchRefusal({ profile, status, ended = false }) {
	if (!profile) return 'the launch named no profile to start afresh';
	if (status === 'timedOut') return 'its test had timed out';
	if (status === 'interrupted') return 'its test was interrupted';
	if (ended) return 'its test had been torn down';
	return null;
}

module.exports = {
	BootStall,
	isBootStall,
	isClosedTargetError,
	relaunchRefusal,
	retryBootStall,
	watchLaunch,
	withColdLaunchRetry,
};
