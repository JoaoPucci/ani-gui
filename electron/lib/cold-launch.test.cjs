// The e2e suites' Electron cold launch dies, rarely, with
// Playwright's closed-target signature: the first window is torn
// down underneath the about:blank bounce while the app is still
// settling, and the spec fails at page.goto before asserting
// anything. The retry harness distinguishes exactly that signature
// from real failures — an assertion or launch error must propagate
// immediately, or the retry hides bugs instead of absorbing flakes.

const test = require('node:test');
const assert = require('node:assert/strict');

const { isClosedTargetError, withColdLaunchRetry } = require('./cold-launch.cjs');

const closedTarget = () =>
	new Error('page.goto: Target page, context or browser has been closed');

test('the Playwright closed-target signature is recognized', () => {
	assert.equal(isClosedTargetError(closedTarget()), true);
	assert.equal(isClosedTargetError(new Error('expect(received).toBe(expected)')), false);
	assert.equal(isClosedTargetError('Target page, context or browser has been closed'), true);
});

test('a clean launch runs once and returns its handle', async () => {
	let attempts = 0;
	const got = await withColdLaunchRetry(async () => {
		attempts += 1;
		return 'handle';
	});
	assert.equal(got, 'handle');
	assert.equal(attempts, 1);
});

test('a closed-target death is cleaned up and relaunched', async () => {
	let attempts = 0;
	let cleaned = 0;
	const got = await withColdLaunchRetry(
		async () => {
			attempts += 1;
			if (attempts === 1) throw closedTarget();
			return 'second';
		},
		{
			cleanup: async () => {
				cleaned += 1;
			},
		},
	);
	assert.equal(got, 'second');
	assert.equal(attempts, 2);
	assert.equal(cleaned, 1);
});

test('any other failure propagates without a retry', async () => {
	let attempts = 0;
	await assert.rejects(
		withColdLaunchRetry(async () => {
			attempts += 1;
			throw new Error('spawn ENOENT');
		}),
		/spawn ENOENT/,
	);
	assert.equal(attempts, 1);
});

test('exhausted retries surface the last closed-target error', async () => {
	let attempts = 0;
	await assert.rejects(
		withColdLaunchRetry(
			async () => {
				attempts += 1;
				throw closedTarget();
			},
			{ retries: 2 },
		),
		/has been closed/,
	);
	assert.equal(attempts, 3);
});

test('a cleanup that itself fails does not mask the retry', async () => {
	let attempts = 0;
	const got = await withColdLaunchRetry(
		async () => {
			attempts += 1;
			if (attempts === 1) throw closedTarget();
			return 'ok';
		},
		{
			cleanup: async () => {
				throw new Error('close raced the dead process');
			},
		},
	);
	assert.equal(got, 'ok');
});

// CI run 37241086339: the dead app's close() never settled, so the
// cleanup ate the whole test timeout and the relaunch never ran. A
// cleanup gets a bound; past it the harness relaunches regardless.
test('a cleanup that never settles is abandoned and the relaunch runs', { timeout: 2000 }, async () => {
	let attempts = 0;
	const got = await withColdLaunchRetry(
		async () => {
			attempts += 1;
			if (attempts === 1) throw closedTarget();
			return 'relaunched';
		},
		{
			cleanupTimeoutMs: 50,
			cleanup: () => new Promise(() => {}),
		},
	);
	assert.equal(got, 'relaunched');
	assert.equal(attempts, 2);
});

// ── The boot stall ──────────────────────────────────────────────────
//
// About one CI Playwright run in sixty lost one packaged-app launch to
// the same stall: the backend logs ready and the splash gets through
// its first two steps, then nothing renders. The splash never paints,
// the first page never commits, the renderer never calls the backend,
// and Playwright's launch, which waits for the app's pages to attach,
// blocks until the app's own first-show deadline fails the boot 120 s
// in. It never reproduced locally. The fixtures under
// fixtures/boot-stall/ are real app outputs, trimmed of the session
// bus's noise: the four stalls CI recorded (three ended by the
// deadline, one by its test's own 120 s timeout a moment before it),
// healthy launches from CI and from a local stress run, and two other
// CI boot failures, one before the splash painted and one after.

const fs = require('node:fs');
const path = require('node:path');

const { BootStall, isBootStall, retryBootStall, watchLaunch } = require('./cold-launch.cjs');

const fixture = (name) =>
	fs.readFileSync(path.join(__dirname, 'fixtures', 'boot-stall', name), 'utf8');

const STALLS = [
	'stall-ci-48372957813.txt',
	'stall-ci-51308302929.txt',
	'stall-ci-51310460804.txt',
	'stall-ci-pr632.txt',
];

test('each of the four recorded stalls is the boot stall', () => {
	for (const name of STALLS) assert.equal(isBootStall(fixture(name)), true, name);
});

test('a stall is recognised from its splash going stuck, before the deadline fails the boot', () => {
	// What the app had written 16 s in, when its splash went stuck: the
	// launch is still blocked, and the deadline is 104 s away.
	const early = fixture('stall-ci-48372957813.txt').split('[main] splash shown')[0];
	assert.ok(!early.includes('ready-to-show within'));
	assert.equal(isBootStall(early), true);
});

test('a stall is recognised from the deadline alone', () => {
	const late = fixture('stall-ci-51308302929.txt')
		.split('\n')
		.filter((line) => !line.includes('splash stuck'))
		.join('\n');
	assert.equal(isBootStall(late), true);
});

test('a stall whose output came with Windows line endings is still the stall', () => {
	assert.equal(isBootStall(fixture('stall-ci-pr632.txt').replace(/\n/g, '\r\n')), true);
});

test('healthy launches are not the stall, painted or stopped before their paint', () => {
	for (const name of ['healthy-ci-pr632.txt', 'healthy-local-painted.txt', 'healthy-local-unpainted.txt']) {
		assert.equal(isBootStall(fixture(name)), false, name);
	}
});

test('other boot failures are not the stall, before the splash painted or after', () => {
	for (const name of ['failed-before-paint-ci-46250795320.txt', 'failed-after-paint-ci-47730298222.txt']) {
		assert.equal(isBootStall(fixture(name)), false, name);
	}
});

/** The stall at `name`, with every line `drop` matches taken out and
 *  `extra` lines added at the end. */
const varied = (name, { drop = () => false, extra = [] } = {}) =>
	[
		...fixture(name)
			.split('\n')
			.filter((line) => !drop(line)),
		...extra,
	].join('\n');

test('a backend that never logged ready is not the stall', () => {
	for (const name of STALLS) {
		assert.equal(isBootStall(varied(name, { drop: (l) => l.includes('ani-gui-backend ready') })), false, name);
	}
});

test('a splash that painted is not the stall: a crash or a late page after the paint fails as it is', () => {
	for (const name of STALLS) {
		assert.equal(isBootStall(varied(name, { extra: ['[stdout] [main] splash painted (+359 ms)'] })), false, name);
	}
	// A late first page after the paint, which splash-stuck.spec.ts
	// makes on purpose: the splash goes stuck all the same.
	const late = fixture('stall-ci-48372957813.txt').replace(
		'[stdout] [main] splash stuck',
		'[stdout] [main] splash shown (+195 ms)\n[stdout] [main] splash painted (+252 ms)\n[stdout] [main] splash stuck',
	);
	assert.equal(isBootStall(late), false);
});

test('a boot that failed for any other reason is not the stall, though the splash never painted', () => {
	const otherReason = varied('stall-ci-51308302929.txt', {
		drop: (l) => l.includes('splash stuck') || l.includes('ready-to-show within'),
		extra: ["[stderr] [main] startup failed: Error: ERR_UNEXPECTED (-9) loading 'app://localhost/'"],
	});
	assert.equal(isBootStall(otherReason), false);
	// The stuck splash does not excuse a second, different failure.
	const both = varied('stall-ci-48372957813.txt', {
		extra: ['[stderr] [main] startup failed: Error: renderer gone before the first show (crashed)'],
	});
	assert.equal(isBootStall(both), false);
});

test('a renderer that ran, a splash page that loaded or crashed, or a first page that rendered is not the stall', () => {
	const lines = [
		'[stdout] [renderer:verbose] [play] quality: auto, 2 levels',
		'[stderr] [renderer] did-fail-load app://localhost/: -9 ERR_UNEXPECTED',
		'[stdout] [main] splash shown without a paint 250 ms after its page loaded (+600 ms)',
		"[stdout] [main] splash's page went (crashed) (+700 ms)",
		'[stdout] [main] splash lost: its page could not load (-2 ERR_FAILED) (+800 ms)',
		"[stdout] [main] app's first page rendered",
		'[stdout] [main] splash step 3, page (+427 ms)',
	];
	for (const line of lines) {
		for (const name of STALLS) assert.equal(isBootStall(varied(name, { extra: [line] })), false, `${name} + ${line}`);
	}
});

test('output without the splash going stuck or the deadline is not the stall yet', () => {
	const before = fixture('stall-ci-48372957813.txt').split('[main] splash stuck')[0];
	assert.equal(isBootStall(before), false);
	assert.equal(isBootStall(''), false);
});

// ── One launch, watched while it is pending ─────────────────────────

/** A fake of what launch.ts hands watchLaunch: an app whose output the
 *  test writes, and a launch that settles when the test says. */
function fakeLaunch() {
	let text = '';
	const listeners = new Set();
	let settle;
	const pending = new Promise((resolve, reject) => {
		settle = { resolve, reject };
	});
	const calls = { launch: 0, abandon: 0, discard: [] };
	return {
		calls,
		write(more) {
			text += more;
			for (const l of [...listeners]) l();
		},
		resolve: (app) => settle.resolve(app),
		reject: (err) => settle.reject(err),
		listening: () => listeners.size,
		opts: (extra = {}) => ({
			launch: () => {
				calls.launch += 1;
				return pending;
			},
			output: () => text,
			onOutput: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			abandon: async () => {
				calls.abandon += 1;
			},
			discard: async (app) => {
				calls.discard.push(app);
			},
			settleMs: 50,
			...extra,
		}),
	};
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test('a launch that resolves is handed over, and its output is no longer watched', async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(f.opts());
	f.write(fixture('healthy-local-painted.txt'));
	f.resolve('app');
	assert.equal(await launched, 'app');
	assert.equal(f.listening(), 0);
	// The app stalling later is the spec's to report, not a launch to redo.
	f.write(fixture('stall-ci-pr632.txt'));
	assert.equal(f.calls.abandon, 0);
});

test('a launch still pending when its app shows the stall is abandoned with the stall', async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(f.opts());
	await tick();
	const early = fixture('stall-ci-48372957813.txt').split('[main] splash shown')[0];
	f.write(early);
	const err = await launched.then(
		() => assert.fail('resolved'),
		(e) => e,
	);
	assert.ok(err instanceof BootStall);
	assert.equal(err.output, early);
	assert.equal(f.calls.abandon, 1);
	assert.equal(f.listening(), 0);
});

test("a stall carries what the app wrote up to it, and all it wrote until it was stopped", async () => {
	const f = fakeLaunch();
	const opts = f.opts({
		abandon: async () => {
			f.calls.abandon += 1;
			f.write('\n[stdout] [main] splash lost: its page could not load (ERR_FAILED) (+16047 ms)\n');
		},
	});
	const launched = watchLaunch(opts);
	const stall = fixture('stall-ci-48372957813.txt').split('[main] splash shown')[0];
	f.write(stall);
	const err = await launched.then(
		() => assert.fail('resolved'),
		(e) => e,
	);
	assert.equal(err.output, stall);
	assert.ok(err.record.startsWith(stall));
	assert.match(err.record, /splash lost/);
	assert.equal(isBootStall(err.record), false, 'what came after the stop is not the evidence');
});

test('a second stall carries its own output and record', async () => {
	const second = new BootStall('second output', { record: 'second record' });
	const err = await retryBootStall(
		async (i) => {
			if (i === 0) throw new BootStall('first output', { record: 'first record' });
			throw second;
		},
		{ onRetry: async () => {} },
	).then(
		() => assert.fail('resolved'),
		(e) => e,
	);
	assert.equal(err.output, 'second output');
	assert.equal(err.record, 'second record');
});

test('a launch that resolves only after it was abandoned is discarded', async () => {
	const f = fakeLaunch();
	const opts = f.opts({
		abandon: async () => {
			f.calls.abandon += 1;
			// Playwright's launch settling as the stalled app goes.
			f.resolve('late app');
		},
	});
	const launched = watchLaunch(opts);
	f.write(fixture('stall-ci-pr632.txt'));
	await assert.rejects(launched, BootStall);
	assert.deepEqual(f.calls.discard, ['late app']);
});

test('a launch that never settles after it was abandoned is not waited on past its bound', { timeout: 2000 }, async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(f.opts());
	f.write(fixture('stall-ci-pr632.txt'));
	await assert.rejects(launched, BootStall);
});

test('a launch that fails is reported as it failed, unless its output is the stall', async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(f.opts());
	f.write(fixture('healthy-local-unpainted.txt'));
	f.reject(new Error('spawn ENOENT'));
	await assert.rejects(launched, /spawn ENOENT/);
	assert.equal(f.calls.abandon, 0);

	// The deadline's line read only once the launch had already failed.
	const g = fakeLaunch();
	const opts = g.opts({ onOutput: () => () => {} });
	const failed = watchLaunch(opts);
	g.write(fixture('stall-ci-51308302929.txt'));
	g.reject(new Error('Process failed to launch!'));
	await assert.rejects(failed, BootStall);
	assert.equal(g.calls.abandon, 1);
});

test('a real boot failure is reported as it failed, with no abandon', async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(f.opts());
	f.write(fixture('failed-before-paint-ci-46250795320.txt'));
	f.reject(new Error('Process failed to launch!'));
	await assert.rejects(launched, /Process failed to launch/);
	assert.equal(f.calls.abandon, 0);
});

test('a stalled app that cannot be stopped fails the launch, saying it stalled', async () => {
	const f = fakeLaunch();
	const launched = watchLaunch(
		f.opts({
			abandon: async () => {
				throw new Error('process group 4242 outlived SIGKILL by 2000 ms');
			},
		}),
	);
	f.write(fixture('stall-ci-pr632.txt'));
	const err = await launched.then(
		() => assert.fail('resolved'),
		(e) => e,
	);
	assert.ok(!(err instanceof BootStall), 'a stall that left its app behind is not relaunched');
	assert.match(err.message, /stalled/);
	assert.match(err.message, /outlived SIGKILL/);
});

// ── Retried once ────────────────────────────────────────────────────

const stall = () => new BootStall(fixture('stall-ci-pr632.txt'));

test('a launch that does not stall runs once', async () => {
	let attempts = 0;
	let retried = 0;
	const got = await retryBootStall(
		async () => {
			attempts += 1;
			return 'app';
		},
		{ onRetry: async () => (retried += 1) },
	);
	assert.equal(got, 'app');
	assert.equal(attempts, 1);
	assert.equal(retried, 0);
});

test('a stalled launch is reported and launched once more', async () => {
	const attempts = [];
	const reports = [];
	const got = await retryBootStall(
		async (i) => {
			attempts.push(i);
			if (i === 0) throw stall();
			return 'second';
		},
		{ onRetry: async (err) => reports.push(err) },
	);
	assert.equal(got, 'second');
	assert.deepEqual(attempts, [0, 1]);
	assert.equal(reports.length, 1);
	assert.ok(reports[0] instanceof BootStall);
	assert.match(reports[0].output, /splash stuck/);
});

test('a second stall fails the launch: there is one retry', async () => {
	let attempts = 0;
	const err = await retryBootStall(
		async () => {
			attempts += 1;
			throw stall();
		},
		{ onRetry: async () => {} },
	).then(
		() => assert.fail('resolved'),
		(e) => e,
	);
	assert.equal(attempts, 2);
	assert.ok(err instanceof BootStall);
	assert.match(err.message, /again/);
});

test('any other failure propagates at once, on either attempt', async () => {
	let attempts = 0;
	await assert.rejects(
		retryBootStall(
			async () => {
				attempts += 1;
				throw new Error('spawn ENOENT');
			},
			{ onRetry: async () => assert.fail('retried') },
		),
		/spawn ENOENT/,
	);
	assert.equal(attempts, 1);

	let second = 0;
	await assert.rejects(
		retryBootStall(
			async (i) => {
				second += 1;
				if (i === 0) throw stall();
				throw new Error('no app window: the app exited with code 1');
			},
			{ onRetry: async () => {} },
		),
		/exited with code 1/,
	);
	assert.equal(second, 2);
});

test('a retry that cannot be prepared fails the launch with the stall, unrelaunched', async () => {
	let attempts = 0;
	await assert.rejects(
		retryBootStall(
			async () => {
				attempts += 1;
				throw stall();
			},
			{
				onRetry: async () => {
					throw new Error('not relaunched: the launch named no profile to start afresh');
				},
			},
		),
		/no profile/,
	);
	assert.equal(attempts, 1);
});

// A test's timeout has to grow the moment the stall is seen: stopping
// the stalled app and its backend can take seconds more, and a test
// whose timeout came during them would end before its relaunch.
test('a stall is told, with its evidence, before its app is abandoned', async () => {
	const f = fakeLaunch();
	const order = [];
	const launched = watchLaunch(
		f.opts({
			onStall: (output) => order.push(['stall', output]),
			abandon: async () => {
				order.push(['abandon']);
			},
		}),
	);
	const stall = fixture('stall-ci-pr632.txt');
	f.write(stall);
	await assert.rejects(launched, BootStall);
	assert.deepEqual(order, [['stall', stall], ['abandon']]);
});

test('a launch that resolves, or fails some other way, tells of no stall', async () => {
	const told = [];
	const ok = fakeLaunch();
	const launched = watchLaunch(ok.opts({ onStall: (o) => told.push(o) }));
	ok.write(fixture('healthy-local-painted.txt'));
	ok.resolve('app');
	await launched;
	const bad = fakeLaunch();
	const failed = watchLaunch(bad.opts({ onStall: (o) => told.push(o) }));
	bad.write(fixture('failed-after-paint-ci-47730298222.txt'));
	bad.reject(new Error('Process failed to launch!'));
	await assert.rejects(failed, /Process failed to launch/);
	assert.deepEqual(told, []);
});

// ── Whether a stalled launch may be made again ──────────────────────

const { relaunchRefusal } = require('./cold-launch.cjs');

test('a stalled launch is made again while its test runs, with a profile to start afresh', () => {
	assert.equal(relaunchRefusal({ profile: true, status: 'passed' }), null);
	// A soft assertion that failed leaves the test running.
	assert.equal(relaunchRefusal({ profile: true, status: 'failed' }), null);
	// A launch outside any test (no test info).
	assert.equal(relaunchRefusal({ profile: true, status: undefined }), null);
});

test('a stalled launch is not made again for a test that has ended, or without a profile', () => {
	assert.match(relaunchRefusal({ profile: true, status: 'timedOut' }), /timed out/);
	assert.match(relaunchRefusal({ profile: true, status: 'interrupted' }), /interrupted/);
	assert.match(relaunchRefusal({ profile: false, status: 'passed' }), /named no profile to start afresh/);
});

test('a stalled launch is not made again once its test has been torn down, whatever its status says', () => {
	// A worker that stops on an unhandled error fails the test and tears
	// it down while its body is still in the abandon: the status reads
	// 'failed', as a soft assertion's does, yet nothing would stop a
	// relaunch made now, and what the test set up may be gone.
	for (const status of ['passed', 'failed', undefined]) {
		assert.match(relaunchRefusal({ profile: true, status, ended: true }), /torn down/, String(status));
	}
	assert.equal(relaunchRefusal({ profile: true, status: 'failed', ended: false }), null);
});
