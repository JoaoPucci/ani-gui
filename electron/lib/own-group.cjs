'use strict';

// Stopping the app an e2e spec launched: its process group, and nothing
// that merely sits near it in the process table.
//
// Playwright starts the app detached (its process launcher spawns with
// `detached: true` off Windows), so the app's main process leads a
// process group, and a session, of its own, whose id is its pid.
// Chromium's helper processes and the app's keyring helper run in that
// group. The backend does not: the app starts it in a group of its own,
// and the backend shuts itself down once the app's end of its stdin
// closes, however the app ended (lib/backend-spawn.cjs).
//
// The stop asks the main process alone to quit (SIGTERM to its pid), as
// a user's kill of the app does, and leaves its helpers for it to bring
// down. SIGTERM to the whole group kills Chromium's zygote and GPU
// process in the same instant as it reaches the main process. The app
// then usually ends by that SIGTERM rather than quitting, its profile
// lock left behind (lib/termination-signals.cjs); when
// Chromium gets there first, the main process finds its GPU process
// gone, fails to start another through the dead zygote, and aborts as
// it quits ("GPU process isn't usable. Goodbye.", a SIGTRAP the host's
// crash reporter is called for). Only SIGKILL, which nothing handles
// and which leaves no core, goes to the group.
//
// A stop told the app may not quit (`quit: false`) sends no SIGTERM at
// all and kills the group outright. That is for an app whose own quit
// does harm: the stalled launch e2e/launch.ts abandons while
// Playwright's launch is still pending on it (abandonStalled says why).
//
// A group id is only worth signalling while it is provably the app's:
//
//   - While Node has not reaped the main process. `exitCode` and
//     `signalCode` stay null until Node reports the exit, and an
//     unreaped pid — the group's id with it — is not handed to anything
//     else. Before every signal the main process is also checked in
//     /proc: it still leads its group, and runs the binary the test
//     launched. libuv reaps every exited child before it reports any of
//     them, so for a moment a reaped child can still read as unreaped;
//     its /proc/<pid> entry is gone by then, and the check refuses to
//     signal.
//   - As its exit is reported. The 'exit' handler runs right after the
//     reap, before anything else in the test runs, and a group id is
//     not given out while anything is left in the group, so a signal
//     sent there reaches only what the app left behind.
//     lib/backend-spawn.cjs's reapOnExit stops the backend's group on
//     the same reasoning.
//   - Never after. Once the group empties its id is free, and a later
//     signal could reach whoever is handed it.
//
// Linux only (reads /proc), as the e2e suite is.

const fs = require('node:fs');

/**
 * The fields of a /proc/<pid>/stat line a stop reads: the state letter,
 * the process group, the session. The command name in parentheses may
 * itself hold spaces and parentheses, so fields are counted from the
 * last closing one. Null for a line that does not parse.
 */
function statFields(text) {
	const close = String(text).lastIndexOf(')');
	if (close < 0) return null;
	// state, parent, process group, session, ...
	const f = String(text)
		.slice(close + 2)
		.split(' ');
	const pgrp = Number(f[2]);
	const session = Number(f[3]);
	if (!/^[A-Za-z]$/.test(f[0] || '') || !Number.isInteger(pgrp) || !Number.isInteger(session)) {
		return null;
	}
	return { state: f[0], pgrp, session };
}

function exited(child) {
	return child.exitCode !== null || child.signalCode !== null;
}

/**
 * Whether `child` is still the group leader the test launched: unreaped,
 * leading its own group, running `exe` (when given). 'exited' once Node
 * has reaped it; 'zombie' when it has died and awaits that reap, or is
 * exiting (its executable already released). Throws
 * when the process is not one this module may signal.
 */
function leaderState(child, { exe, readFile, readLink }) {
	if (exited(child)) return 'exited';
	const pid = child.pid;
	let stat;
	try {
		stat = statFields(readFile(`/proc/${pid}/stat`, 'utf8'));
	} catch {
		stat = null;
	}
	// Unreaped, yet unreadable: nothing here can vouch for it.
	if (!stat) throw new Error(`process ${pid} cannot be read in /proc; not signalled`);
	if (stat.pgrp !== pid) {
		throw new Error(`process ${pid} does not lead a process group of its own; not signalled`);
	}
	if (stat.state === 'Z') return 'zombie';
	if (exe !== undefined) {
		let running;
		try {
			running = readLink(`/proc/${pid}/exe`);
		} catch (err) {
			// Unreaped, leading its group, and its executable already
			// released: it is exiting, and its reap will sweep the group.
			if (err && err.code === 'ENOENT') return 'zombie';
			throw new Error(`process ${pid}'s binary cannot be read (${err && err.code}); not signalled`);
		}
		// The binary rebuilt under it since the launch: still the process
		// the test started, from the same path.
		running = running.replace(/ \(deleted\)$/, '');
		if (running !== exe) {
			throw new Error(`process ${pid} runs ${running}, not ${exe}; not signalled`);
		}
	}
	return 'running';
}

function within(promise, ms) {
	let timer;
	return Promise.race([
		promise.then(() => true),
		new Promise((resolve) => {
			timer = setTimeout(() => resolve(false), ms);
		}),
	]).finally(() => clearTimeout(timer));
}

/**
 * Stop the process group `child` leads — the app a spec launched — and
 * resolve with how it ended:
 *
 *   - 'exited': it had already exited and been reaped, by its own quit
 *     (an end by a signal throws, as below). Nothing is signalled; its group id
 *     can no longer be shown to be the app's.
 *   - 'stopped': it exited after SIGTERM to the leader, or was found
 *     exiting and exited without one.
 *   - 'killed': it outlived SIGTERM by `termMs`, and exited after
 *     SIGKILL to its group — or, found exiting by then, without one.
 *     With `quit: false` there is no SIGTERM: the group is killed at
 *     once, and a leader found exiting is left to its reap.
 *
 * Whatever the app leaves in its group when it exits is killed in the
 * turn its exit is reported. Throws, signalling nothing further, when
 * the process is not the leader this module may signal (see
 * `leaderState`), or when it outlives SIGKILL by `killMs`. Throws too,
 * once it has gone, when it ended by a signal the stop did not send:
 * it crashed as it quit, or before the stop it crashed or was killed
 * from outside it.
 *
 * `kill`, `readFile` and `readLink` are process.kill, fs.readFileSync
 * and fs.readlinkSync; tests replace them.
 */
async function stopOwnGroup(
	child,
	{
		exe,
		termMs = 5000,
		killMs = 5000,
		quit = true,
		kill = (pid, signal) => process.kill(pid, signal),
		readFile = fs.readFileSync,
		readLink = fs.readlinkSync,
	} = {},
) {
	const io = { exe, readFile, readLink };
	const sent = new Set();
	// How the leader ended, once it has. A signal the stop did not send
	// is a failure: before the stop asked it to quit, when nothing was
	// sent yet, a crash or a kill from outside the stop (Playwright's own
	// close SIGKILLs the group when it gives up); after, a crash as it
	// quit.
	const ended = (how) => {
		const by = child.signalCode;
		if (by && !sent.has(by)) {
			throw new Error(
				sent.size === 0
					? `process ${pid} ended by ${by} before the stop asked it to quit: a crash, or a kill from outside the stop`
					: `process ${pid} ended by ${by}, a signal the stop did not send: it crashed as it quit`,
			);
		}
		return how;
	};
	const pid = child.pid;
	const first = leaderState(child, io);
	if (first === 'exited') return ended('exited');
	const signal = (sig, target = -pid) => {
		try {
			kill(target, sig);
		} catch (err) {
			if (!err || err.code !== 'ESRCH') throw err;
		}
	};
	const gone = new Promise((resolve) => {
		child.once('exit', () => {
			// The reap's own turn: the group id is still the app's. An
			// event handler has nowhere to report a failure to; the
			// group is the app's either way.
			try {
				signal('SIGKILL');
			} catch {
				// Not ESRCH, and nothing to do about it here.
			}
			resolve();
		});
	});
	if (quit) {
		if (first === 'running') {
			sent.add('SIGTERM');
			signal('SIGTERM', pid);
		}
		if (await within(gone, termMs)) return ended('stopped');
	}
	const second = leaderState(child, io);
	if (second === 'exited') return ended('stopped');
	if (second === 'running') {
		sent.add('SIGKILL');
		signal('SIGKILL');
	}
	if (await within(gone, killMs)) return ended('killed');
	throw new Error(`process group ${pid} outlived SIGKILL by ${killMs} ms`);
}

/**
 * Whether nothing is left in the process group `pgid`: signal 0, which
 * delivers nothing, finds no member. Once a group has emptied, its id
 * can be handed to someone else's new group, which then reads as not
 * empty — a false failure, never a signal sent.
 */
function groupEmpty(pgid, { kill = (pid, signal) => process.kill(pid, signal) } = {}) {
	try {
		kill(-pgid, 0);
		return false;
	} catch (err) {
		if (err && err.code === 'ESRCH') return true;
		throw err;
	}
}

module.exports = { groupEmpty, statFields, stopOwnGroup };
