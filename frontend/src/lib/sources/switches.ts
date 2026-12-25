/**
 * The switches of Settings' "Streaming sources" list: each press saves
 * the settings' switched-off list, one save at a time, and the rows
 * are read again after each. `$lib/sources/settings-list` runs them
 * beside the list's checks.
 *
 * Which switch is locked is the backend's rule, and the rows say it.
 * Rows drawn while a save is out may say it of the list before that
 * save, both ways: a switch drawn locked that the save frees, and one
 * drawn free that the save leaves the last on. So a press that would
 * switch a source off while a save is out waits for the saves before
 * it to land and is decided on the rows read after them: it switches
 * if the backend now allows it, and says why not if not. When those
 * rows could not be read, the press is sent and the backend decides:
 * it refuses a list that leaves no source on. Until then
 * the switch stays as drawn and "Check now" leaves the source out. A
 * press that switches a source on can never leave none on, and flips
 * at once.
 */

import type { SourceRow } from '$lib/api';
import { waited } from './check-steps';
import { offAfter } from './source-rows';
import { drawSwitched, markLocked, markWaiting } from './settled';
import { createHeldQueue } from '$lib/settings/held-queue';

/** What the switches are run with. */
export interface SwitchesHost {
	/** The rows as drawn now. */
	rows(): SourceRow[];
	/** Draw `rows`, a press having moved a switch. */
	draw(rows: SourceRow[]): void;
	/** Say why the locked switch did not move. */
	nudge(): void;
	/** The sources whose switch was pressed off and waits. */
	waiting(ids: string[]): void;
	/** Save the settings with `off` as their switched-off list.
	 *  `told` says whether the press came after every failed save was
	 *  told. A press made before was decided without knowing that
	 *  change failed, so its save landing must not take the failure
	 *  down. One made after was decided seeing it. */
	saveOff(off: string[], told: boolean): Promise<void>;
	/** The switched-off list the settings hold now. */
	storedOff(): readonly string[] | null;
	/** A write that failed, for the page's error block. */
	failed(error: unknown): void;
	/** Read the rows again and draw them; answers whether they were
	 *  read. */
	reread(): Promise<boolean>;
	/** Whether a press waits, or its save is still to finish, changed. */
	changed?(): void;
}

/** Whether a click on `id`'s switch, which left its box `checked`, is
 *  cancelled. The control draws the switch: a press may move it at
 *  once, wait for a save, or be refused. A click the drawn `rows` do
 *  not follow is cancelled, so the box keeps what is drawn. Chromium
 *  puts a cancelled box back after the handler, over anything drawn
 *  meanwhile, so a click that moved the switch must not be. */
export function cancelsClick(rows: readonly SourceRow[], id: string, checked: boolean): boolean {
	return rows.find((r) => r.id === id)?.on !== checked;
}

export function createSwitches(host: SwitchesHost) {
	const queue = createHeldQueue(() => host.changed?.());
	// Switches pressed whose write is still out, as pressed, and each
	// source's last press, kept after its write lands: a save clears
	// its source's flip only when it is that press's own.
	const flips: Record<string, boolean> = {};
	const lastPress: Record<string, number> = {};
	let presses = 0;
	// The presses made by the time the last failed save was told.
	let toldAt = 0;
	// Sources whose last press switches them off and waits.
	const held = new Set<string>();
	// Moves when a switch's write starts and when it ends: rows asked
	// for before it moved may predate that write, and are set aside.
	let writes = 0;
	// The rows could not be read after the last save: they may predate
	// it, so a waiting press is not decided on them.
	let unread = false;

	async function save(id: string, on: boolean, press: number): Promise<void> {
		writes += 1;
		try {
			await host.saveOff(offAfter(host.storedOff() ?? [], id, on), press > toldAt);
		} catch (e) {
			toldAt = presses;
			host.failed(e);
		} finally {
			// Written, refused, or told to a page that is gone: the reads
			// that follow are what the backend kept, unless the switch was
			// pressed again meanwhile, to either side. Read whatever telling
			// a failure did, so a switch drawn as pressed goes back to what
			// the backend kept.
			if (lastPress[id] === press) delete flips[id];
			writes += 1;
			unread = !(await host.reread());
		}
	}

	// The press is saved whatever drawing it does: a draw that throws is
	// logged (`./settled`), and the save that follows clears the flip as
	// it lands.
	function flip(id: string, on: boolean): void {
		flips[id] = on;
		drawSwitched(host, id, on);
	}

	/** A press that waited, decided on the rows the saves before it
	 *  left. A later press of the same switch decides in its place. */
	async function decide(id: string, on: boolean, press: number): Promise<void> {
		if (lastPress[id] !== press) return;
		unhold(id);
		let outcome = waited(host.rows(), id, on);
		// Rows not read since the save before may say a lock that save
		// lifted: the backend decides, and refuses a list that leaves no
		// source on.
		if (outcome === 'locked' && unread) outcome = 'switch';
		if (outcome === 'locked') markLocked(host);
		if (outcome !== 'switch') {
			delete flips[id];
			return;
		}
		flip(id, on);
		await save(id, on, press);
	}

	// A mark that throws is logged (`./settled`): the press is decided
	// and saved all the same.
	function hold(id: string): void {
		held.add(id);
		markWaiting(host, [...held]);
	}

	function unhold(id: string): void {
		if (held.delete(id)) markWaiting(host, [...held]);
	}

	function toggle(id: string): Promise<void> {
		const row = host.rows().find((r) => r.id === id);
		if (!row) return queue.tail();
		const on = !row.on;
		const waiting = queue.waiting();
		if (row.locked && waiting === 0) {
			host.nudge();
			return queue.tail();
		}
		const press = ++presses;
		lastPress[id] = press;
		if (!on && waiting > 0) {
			hold(id);
			return queue.enqueue(() => decide(id, on, press));
		}
		unhold(id);
		flip(id, on);
		return queue.enqueue(() => save(id, on, press));
	}

	return {
		toggle,
		flips,
		writes: () => writes,
		/** Whether a press waits, or its save is still to finish. */
		pending: () => queue.waiting() > 0,
		/** Settles once every press made so far has finished. */
		drained: queue.drained
	};
}
