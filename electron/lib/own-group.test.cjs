// How an e2e spec stops the app it launched: the process group the app
// leads, signalled only while that group is provably the app's, and
// nothing outside it. The processes here are real (sh and sleep), each
// started detached as Playwright starts the app, so each leads a group
// of its own.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const fc = require('fast-check');

const { groupEmpty, statFields, stopOwnGroup } = require('./own-group.cjs');

const linuxOnly = { skip: process.platform !== 'linux' && 'the stop reads the group from /proc, which is Linux only' };
const SH = '/bin/sh';
const shExe = () => fs.realpathSync(SH);

/** Run `script` under sh, leading a group of its own; resolves once it
 *  has printed its first line (a pid it started, or "ready"). */
async function leader(script, { detached = true } = {}) {
	const child = spawn(SH, ['-c', script], { stdio: ['ignore', 'pipe', 'ignore'], detached });
	const line = await new Promise((resolve, reject) => {
		child.once('error', reject);
		child.stdout.once('data', (d) => resolve(String(d).trim()));
	});
	// Nothing more is read; a member still holding the pipe must not
	// keep the test process waiting on it.
	child.stdout.destroy();
	return { child, line };
}

// A killed process whose parent is gone waits as a zombie until PID 1
// reaps it, and some container runtimes' PID 1 never does. A zombie runs
// nothing and holds no descriptors, so it counts as gone here.
function alive(pid) {
	try {
		process.kill(pid, 0);
	} catch {
		return false;
	}
	try {
		return statFields(fs.readFileSync(`/proc/${pid}/stat`, 'utf8')).state !== 'Z';
	} catch {
		return false;
	}
}

async function until(predicate, ms = 2000) {
	const deadline = Date.now() + ms;
	while (!predicate()) {
		if (Date.now() > deadline) return false;
		await new Promise((resolve) => setTimeout(resolve, 20));
	}
	return true;
}

/** Kill what a test left running: the leader's group while the leader
 *  is unreaped (the group is then provably its own), and any process
 *  outside it by the pid the leader reported, while that process is
 *  still running (a running process keeps its pid). */
function cleanup(child, ...outside) {
	if (!exitedAlready(child)) {
		try {
			process.kill(-child.pid, 'SIGKILL');
		} catch {
			// Not a group leader, or nothing left in its group.
		}
		child.kill('SIGKILL');
	}
	for (const pid of outside.filter(alive)) {
		try {
			process.kill(pid, 'SIGKILL');
		} catch {
			// Already gone.
		}
	}
}

/** Whether process `pid` runs a binary whose path ends in `name`. */
function runs(pid, name) {
	try {
		return fs.readlinkSync(`/proc/${pid}/exe`).endsWith(name);
	} catch {
		return false;
	}
}

/** A kill that records instead of signalling. */
function spyKill() {
	const calls = [];
	const kill = (pid, signal) => {
		calls.push([pid, signal]);
	};
	return { calls, kill };
}

test('a stat line parses whatever the command name holds', () => {
	const comm = fc.string({ maxLength: 16 }).filter((s) => !s.includes('\n'));
	const id = fc.integer({ min: 1, max: 4194304 });
	fc.assert(
		fc.property(id, comm, fc.constantFrom('R', 'S', 'D', 'Z', 'T'), id, id, id, (pid, name, state, parent, pgrp, session) => {
			const line = `${pid} (${name}) ${state} ${parent} ${pgrp} ${session} 34816 0 -1 4194560\n`;
			assert.deepEqual(statFields(line), { state, pgrp, session });
		}),
	);
});

test('a line that is not a stat line parses to nothing', () => {
	for (const text of ['', 'garbage', '12 (sh)', '12 (sh) S x y z']) {
		assert.equal(statFields(text), null, JSON.stringify(text));
	}
});

test('the leader is stopped with SIGTERM, and what it started in its group goes with it', linuxOnly, async () => {
	const { child, line } = await leader('sleep 300 & echo $!; wait');
	const member = Number(line);
	try {
		assert.equal(await stopOwnGroup(child, { exe: shExe() }), 'stopped');
		assert.equal(await until(() => !alive(member)), true, 'the member is gone');
	} finally {
		cleanup(child);
	}
});

test('SIGTERM goes to the leader alone: its members are left for it to bring down', linuxOnly, async () => {
	// The shape of the app: Chromium's main process quits cleanly on
	// SIGTERM, but a helper it relies on (its zygote, which launches the
	// GPU process) killed by the same SIGTERM makes it abort as it quits
	// — "GPU process isn't usable. Goodbye.", a SIGTRAP. This leader
	// stands in for it without a crash signal: told to stop, it exits 0
	// if its member is still there to stop, and 3 if the member was
	// signalled with it and is already gone.
	const { child, line } = await leader(
		`trap 'sleep 0.3; kill -0 $m 2>/dev/null || exit 3; kill -KILL $m; exit 0' TERM; sleep 300 & m=$!; echo $m; while :; do wait; done`,
	);
	const member = Number(line);
	try {
		assert.equal(await stopOwnGroup(child, { exe: shExe() }), 'stopped');
		assert.equal(child.exitCode, 0, 'the leader found its member alive as it quit');
		assert.equal(await until(() => !alive(member)), true, 'the member is gone');
	} finally {
		cleanup(child, member);
	}
});

test('a leader that ends by a signal the stop did not send fails the stop: it crashed as it quit', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4247, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		kill: (pid, signal) => {
			spy.kill(pid, signal);
			if (signal !== 'SIGTERM') return;
			child.signalCode = 'SIGTRAP';
			child.emit('exit', null, 'SIGTRAP');
		},
		readFile: () => '4247 (app) S 1 4247 4247 0 -1',
		readLink: () => '/opt/app/bin',
	});
	await assert.rejects(stop, /ended by SIGTRAP/);
	assert.deepEqual(spy.calls, [
		[4247, 'SIGTERM'],
		[-4247, 'SIGKILL'],
	]);
});

test('a leader that had already crashed and been reaped fails the stop, signalling nothing', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4248, exitCode: null, signalCode: 'SIGTRAP' });
	const spy = spyKill();
	await assert.rejects(
		stopOwnGroup(child, { exe: '/opt/app/bin', kill: spy.kill }),
		/ended by SIGTRAP before the stop/,
	);
	assert.deepEqual(spy.calls, []);
});

test('a leader that had crashed and awaits its reap fails the stop, as having crashed before it', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4249, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		kill: spy.kill,
		readFile: () => '4249 (app) Z 1 4249 4249 0 -1',
		readLink: () => {
			throw new Error('a zombie has no exe');
		},
	});
	child.signalCode = 'SIGTRAP';
	child.emit('exit', null, 'SIGTRAP');
	await assert.rejects(stop, /ended by SIGTRAP before the stop/);
	assert.deepEqual(spy.calls, [[-4249, 'SIGKILL']]);
});

test('a leader found dying after the SIGTERM that ends by another signal fails the stop as a crash on quit', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4250, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		termMs: 10,
		killMs: 1000,
		kill: spy.kill,
		readFile: () => (spy.calls.length > 0 ? '4250 (app) Z 1 4250 4250 0 -1' : '4250 (app) S 1 4250 4250 0 -1'),
		readLink: () => '/opt/app/bin',
	});
	setTimeout(() => {
		child.signalCode = 'SIGSEGV';
		child.emit('exit', null, 'SIGSEGV');
	}, 50);
	await assert.rejects(stop, /ended by SIGSEGV, a signal the stop did not send: it crashed as it quit/);
	assert.deepEqual(spy.calls, [
		[4250, 'SIGTERM'],
		[-4250, 'SIGKILL'],
	]);
});

test('a leader that ignores SIGTERM has its group killed', linuxOnly, async () => {
	const { child, line } = await leader("trap '' TERM; sleep 300 & echo $!; wait");
	const member = Number(line);
	try {
		assert.equal(await stopOwnGroup(child, { exe: shExe(), termMs: 300 }), 'killed');
		assert.equal(await until(() => !alive(member)), true, 'the member is gone');
	} finally {
		cleanup(child);
	}
});

test('what the leader leaves in its group when it exits is killed as it exits', linuxOnly, async () => {
	// The leader quits on SIGTERM; the member is never sent it, ignores
	// it besides, and would outlive the leader.
	const { child, line } = await leader(
		`trap 'exit 0' TERM; (trap '' TERM; exec sleep 300) & echo $!; wait`,
	);
	const member = Number(line);
	try {
		// It ignores SIGTERM once it runs sleep, which it execs after the trap.
		assert.equal(await until(() => runs(member, 'sleep')), true);
		assert.equal(await stopOwnGroup(child, { exe: shExe() }), 'stopped');
		assert.equal(await until(() => !alive(member)), true, 'the member is gone');
	} finally {
		cleanup(child);
	}
});

test('a process the leader started outside its group is left alone', linuxOnly, async () => {
	// As the backend is: in a session of its own, which the app does not
	// signal and this does not either.
	const { child, line } = await leader('setsid sleep 300 & echo $!; wait');
	const outsider = Number(line);
	try {
		// $! is printed before the background process has called setsid.
		const ownSession = () => {
			try {
				return statFields(fs.readFileSync(`/proc/${outsider}/stat`, 'utf8')).session === outsider;
			} catch {
				return false;
			}
		};
		assert.equal(await until(ownSession), true, 'the outsider is in a session of its own');
		assert.equal(await stopOwnGroup(child, { exe: shExe() }), 'stopped');
		await new Promise((resolve) => setTimeout(resolve, 200));
		assert.equal(alive(outsider), true, 'the process outside the group was not signalled');
	} finally {
		cleanup(child, outsider);
	}
});

test('a process that does not lead its own group is not signalled', linuxOnly, async () => {
	const { child } = await leader('echo ready; exec sleep 300', { detached: false });
	const spy = spyKill();
	try {
		await assert.rejects(stopOwnGroup(child, { exe: shExe(), kill: spy.kill }), /does not lead a process group/);
		assert.deepEqual(spy.calls, []);
		assert.equal(alive(child.pid), true);
	} finally {
		cleanup(child);
	}
});

test('a leader running another binary than the one launched is not signalled', linuxOnly, async () => {
	const { child } = await leader('echo ready; exec sleep 300');
	const spy = spyKill();
	try {
		// "ready" comes before the exec; it runs sleep once the exec is done.
		assert.equal(await until(() => runs(child.pid, 'sleep')), true);
		await assert.rejects(stopOwnGroup(child, { exe: shExe(), kill: spy.kill }), /not signalled/);
		assert.deepEqual(spy.calls, []);
		assert.equal(alive(child.pid), true);
	} finally {
		cleanup(child);
	}
});

test('a leader already reaped is not signalled: its group id may be anyone’s by now', linuxOnly, async () => {
	const { child } = await leader('echo ready');
	await new Promise((resolve) => (exitedAlready(child) ? resolve() : child.once('exit', resolve)));
	const spy = spyKill();
	assert.equal(await stopOwnGroup(child, { exe: shExe(), kill: spy.kill }), 'exited');
	assert.deepEqual(spy.calls, []);
});

test('a leader whose executable is already released is left to its reap, not signalled again', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4244, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		termMs: 10,
		killMs: 1000,
		kill: spy.kill,
		readFile: () => '4244 (app) S 1 4244 4244 0 -1',
		readLink: () => {
			if (spy.calls.length > 0) throw Object.assign(new Error('gone'), { code: 'ENOENT' });
			return '/opt/app/bin';
		},
	});
	setTimeout(() => {
		child.exitCode = 0;
		child.emit('exit', 0, null);
	}, 50);
	assert.equal(await stop, 'killed');
	assert.deepEqual(spy.calls, [
		[4244, 'SIGTERM'],
		[-4244, 'SIGKILL'],
	]);
});

test('a leader whose binary was rebuilt under it is still the one launched', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4245, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		kill: (pid, signal) => {
			spy.kill(pid, signal);
			child.exitCode = 0;
			child.emit('exit', 0, null);
		},
		readFile: () => '4245 (app) S 1 4245 4245 0 -1',
		readLink: () => '/opt/app/bin (deleted)',
	});
	assert.equal(await stop, 'stopped');
	assert.deepEqual(spy.calls[0], [4245, 'SIGTERM']);
});

test('a leader whose binary cannot be read for another reason is not signalled', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4246, exitCode: null, signalCode: null });
	const spy = spyKill();
	await assert.rejects(
		stopOwnGroup(child, {
			exe: '/opt/app/bin',
			kill: spy.kill,
			readFile: () => '4246 (app) S 1 4246 4246 0 -1',
			readLink: () => {
				throw Object.assign(new Error('denied'), { code: 'EACCES' });
			},
		}),
		/cannot be read \(EACCES\); not signalled/,
	);
	assert.deepEqual(spy.calls, []);
});

function exitedAlready(child) {
	return child.exitCode !== null || child.signalCode !== null;
}

test('a group that outlives SIGKILL fails the stop', async () => {
	// A stand-in that never reports an exit, as a process stuck in the
	// kernel would not; every check of /proc/<pid> passes.
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4242, exitCode: null, signalCode: null });
	const spy = spyKill();
	await assert.rejects(
		stopOwnGroup(child, {
			exe: '/opt/app/bin',
			termMs: 10,
			killMs: 10,
			kill: spy.kill,
			readFile: () => '4242 (app) S 1 4242 4242 0 -1',
			readLink: () => '/opt/app/bin',
		}),
		/outlived SIGKILL/,
	);
	assert.deepEqual(spy.calls, [
		[4242, 'SIGTERM'],
		[-4242, 'SIGKILL'],
	]);
});

test('a leader that has died and awaits its reap gets no SIGTERM; its group is swept as it is reaped', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4243, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		kill: spy.kill,
		readFile: () => '4243 (app) Z 1 4243 4243 0 -1',
		readLink: () => {
			throw new Error('a zombie has no exe');
		},
	});
	child.exitCode = 0;
	child.emit('exit', 0, null);
	assert.equal(await stop, 'stopped');
	assert.deepEqual(spy.calls, [[-4243, 'SIGKILL']]);
});

test('a stop that may not let the app quit kills its group outright: the leader gets no SIGTERM', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4244, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		quit: false,
		kill: (pid, signal) => {
			spy.kill(pid, signal);
			if (signal === 'SIGKILL' && child.signalCode === null) {
				setImmediate(() => {
					child.signalCode = 'SIGKILL';
					child.emit('exit', null, 'SIGKILL');
				});
			}
		},
		readFile: () => '4244 (app) S 1 4244 4244 0 -1',
		readLink: () => '/opt/app/bin',
	});
	assert.equal(await stop, 'killed');
	// The kill, then the sweep its exit's turn makes of the group.
	assert.deepEqual(spy.calls, [
		[-4244, 'SIGKILL'],
		[-4244, 'SIGKILL'],
	]);
});

test('a leader found dying by a stop that may not let it quit gets no signal; its group is swept as it is reaped', async () => {
	const { EventEmitter } = require('node:events');
	const child = Object.assign(new EventEmitter(), { pid: 4245, exitCode: null, signalCode: null });
	const spy = spyKill();
	const stop = stopOwnGroup(child, {
		exe: '/opt/app/bin',
		quit: false,
		kill: spy.kill,
		readFile: () => '4245 (app) Z 1 4245 4245 0 -1',
		readLink: () => {
			throw new Error('a zombie has no exe');
		},
	});
	child.exitCode = 0;
	child.emit('exit', 0, null);
	assert.equal(await stop, 'killed');
	assert.deepEqual(spy.calls, [[-4245, 'SIGKILL']]);
});

test('a leader killed outright runs no quit of its own, and what it started in its group goes with it', linuxOnly, async () => {
	// Its quit leaves a mark; a kill gives it no turn to.
	const mark = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'own-group-quit-')), 'quit-ran');
	const { child, line } = await leader(`trap ': > '"'${mark}'"'; exit 0' TERM; sleep 300 & echo $!; wait`);
	const member = Number(line);
	try {
		assert.equal(await stopOwnGroup(child, { exe: shExe(), quit: false }), 'killed');
		assert.equal(child.signalCode, 'SIGKILL');
		assert.equal(fs.existsSync(mark), false, 'the leader ran its quit');
		assert.equal(await until(() => !alive(member)), true, 'the member is gone');
	} finally {
		cleanup(child, member);
		fs.rmSync(path.dirname(mark), { recursive: true, force: true });
	}
});

test('an empty group reads as empty, a group with a member does not', linuxOnly, async () => {
	const { child, line } = await leader('sleep 300 & echo $!; wait');
	const member = Number(line);
	try {
		assert.equal(groupEmpty(child.pid), false);
		await stopOwnGroup(child, { exe: shExe() });
		assert.equal(await until(() => groupEmpty(child.pid)), true);
	} finally {
		cleanup(child);
	}
});
