/**
 * The writes of the settings, one at a time, in the order they were
 * made: the Settings page's, and the one change each that the play
 * page's auto-play switch and the account page's primary tracker
 * save. Every write sends the whole settings file, so two out at once
 * can land in either order and the one to land last wins whole: a
 * write made earlier, carrying a value a later one changed, could put
 * that value back. Taken in turn, each write starts once the one
 * before has landed or failed, reads the settings at its turn, and so
 * carries what the writes before it left, a failed one's taken back
 * included.
 */

import { settingsGet, settingsPut, type Config } from '$lib/api';
import { watchOrderSaved } from '$lib/watch-order/session-memo';
import { landed, saveFailed, type ErrorAction, type ErrorBlock } from './error-block';

/** Run writes one at a time: `run(write)` starts `write` once every
 *  write run before it has settled, and answers what it answers.
 *  `changed` hears each time whether a write is out changes. */
export function createWriteChain(changed: () => void = () => {}) {
	let tail: Promise<unknown> = Promise.resolve();
	let out = 0;
	// A failure telling it stops no write: the next change tells again.
	const tell = () => {
		try {
			changed();
		} catch {
			/* told next time */
		}
	};
	function run<T>(write: () => Promise<T>): Promise<T> {
		out += 1;
		tell();
		const turn = tail.then(write);
		tail = turn
			.catch(() => {})
			.then(() => {
				out -= 1;
				tell();
			});
		return turn;
	}
	return Object.assign(run, {
		/** Settles once every write started so far has settled. */
		last: () => tail,
		/** Whether a write run is still out. */
		busy: () => out > 0
	});
}

export type WriteChain = ReturnType<typeof createWriteChain>;

/** How long a Settings page's first read waits for the writes still
 *  out, and those held back before them, before it reads anyway. A
 *  write reads the launch's mode first, which waits up to three seconds
 *  for the flags (backend `flags::store::SETTLE_LIMIT`). The app's window
 *  opens only once they are decided (electron/lib/launch-flags.cjs), so
 *  that wait is spent only in a window with no flags, as in browser-only
 *  dev; this waits past it all the same, so a write made then lands
 *  before the page reads. */
export const READ_WAIT_MS = 5000;

// One chain for every settings write of the run (the app runs one
// instance): a page opened while the last one's write is still out
// reads, and writes, after it.
let sharedChanged = () => {};
const sharedChain = () => createWriteChain(() => sharedChanged());
let shared = sharedChain();

/** `changed` hears each time whether a settings write is out changes
 *  ($lib/settings/pending-writes). */
export function watchSettingsWrites(changed: () => void): void {
	sharedChanged = changed;
}

/** The settings writes of this run: every Settings page's, and the
 *  play and account pages' one change each. */
export function settingsWrites(): WriteChain {
	return shared;
}

/** Once `wait` settles, or after `boundMs`, whichever comes first. */
export function within(wait: Promise<unknown>, boundMs: number): Promise<void> {
	return new Promise<void>((resolve) => {
		const bound = setTimeout(resolve, boundMs);
		const done = () => {
			clearTimeout(bound);
			resolve();
		};
		void wait.then(done, done);
	});
}

/** A fresh chain of settings writes, for a test scenario of its own. */
export function __resetSettingsWritesForTests(): void {
	shared = sharedChain();
}

/** What a write hears of itself, inside its turn, before the next
 *  write's: `failed` when its read or its put failed, `landed` with
 *  what it sent. */
export interface WriteHooks {
	failed?(error: unknown): void;
	landed?(sent: Config): void;
}

/** Save one change to the settings in turn with every other write: at
 *  the write's turn, read the settings as they stand with `get`, apply
 *  `change`, and put the result, so it carries what every write before
 *  it saved. Answers what was sent. */
export function changeInTurn(
	run: WriteChain,
	get: () => Promise<Config>,
	change: (cfg: Config) => Config,
	put: (cfg: Config) => Promise<void>,
	hooks: WriteHooks = {}
): Promise<Config> {
	return run(async () => {
		let next: Config;
		try {
			// A read that fails at the turn fails the write, which puts
			// nothing.
			next = change(await get());
			await put(next);
		} catch (e) {
			hooks.failed?.(e);
			throw e;
		}
		hooks.landed?.(next);
		return next;
	});
}

/** The one way to write the settings: `change`, applied at its turn to
 *  the settings as the backend then holds them, on the run's chain. A
 *  write takes a change, never a whole settings file, so none sends a
 *  copy read before its turn over what another write saved. */
export function writeSettings(
	change: (cfg: Config) => Config,
	hooks: WriteHooks = {}
): Promise<Config> {
	return changeInTurn(shared, () => settingsGet(), change, settingsPut, hooks);
}

/** What the page holds once a save of `sent` landed at `now`: the
 *  order the shows are read in is the one saved (a new one forgets the
 *  answers remembered in the old, $lib/watch-order/session-memo), the
 *  error block down if it was about one of the `actions` the save
 *  stands for, and the time "Saved" is said: now, or, while a failed
 *  save still stands, the time it was last said, so it is not said
 *  beside that failure.
 *  Every save of the page lands through it, whichever control made it,
 *  since a write carries what a failed one before it left. */
export function saveLanded(
	page: { savedOrder: string | null; errorBlock: ErrorBlock; savedAt?: number | null },
	sent: Config,
	now: number,
	actions: readonly ErrorAction[] = ['save']
): { savedOrder: string; savedAt: number | null; errorBlock: ErrorBlock } {
	const errorBlock = actions.reduce(landed, page.errorBlock);
	return {
		savedOrder: watchOrderSaved(page.savedOrder, sent.watch_order),
		// "Saved" is not said beside a failed save still standing.
		savedAt: saveFailed(errorBlock) ? (page.savedAt ?? null) : now,
		errorBlock
	};
}
