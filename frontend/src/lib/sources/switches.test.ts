import { describe, expect, it, vi } from 'vitest';

import type { SourceRow } from '$lib/api';
import { cancelsClick, createSwitches } from './switches';

const row = (id: string, on: boolean) => ({ id, on }) as SourceRow;

describe("a click on a source's switch", () => {
	it('stands when the press moved the switch, so Chromium does not put the box back', () => {
		expect(cancelsClick([row('a', false)], 'a', false)).toBe(false);
		expect(cancelsClick([row('a', true)], 'a', true)).toBe(false);
	});

	it('is cancelled when the press did not move it: it waits, or it is refused', () => {
		expect(cancelsClick([row('a', true)], 'a', false)).toBe(true);
		expect(cancelsClick([row('a', false)], 'a', true)).toBe(true);
	});

	it('is cancelled for a switch the rows no longer have', () => {
		expect(cancelsClick([row('a', true)], 'gone', true)).toBe(true);
	});
});

/** Switches over three sources that are on, whose saves are held
 *  until released and whose rows are not read again. */
function held() {
	let rows = ['a', 'b', 'c'].map((id) => ({ id, on: true, locked: false }) as SourceRow);
	let stored: string[] = [];
	const saves: { off: string[]; release: () => void }[] = [];
	let changes = 0;
	const switches = createSwitches({
		rows: () => rows,
		draw: (next) => (rows = next),
		nudge: () => {},
		waiting: () => {},
		saveOff: (off) =>
			new Promise<void>((resolve) =>
				saves.push({
					off,
					release: () => {
						stored = off;
						resolve();
					}
				})
			),
		storedOff: () => stored,
		failed: () => {},
		reread: async () => true,
		changed: () => (changes += 1)
	});
	return { switches, saves, stored: () => stored, changes: () => changes };
}

const turns = async (n = 5) => {
	for (let i = 0; i < n; i++) await new Promise<void>((r) => setTimeout(r, 0));
};

describe('presses still to finish', () => {
	it('are pending from the press until the last save lands, a waiting press included', async () => {
		const h = held();
		expect(h.switches.pending()).toBe(false);
		void h.switches.toggle('a');
		// Pressed off while a's save is out: b waits for it.
		void h.switches.toggle('b');
		await turns();
		expect(h.switches.pending()).toBe(true);
		expect(h.saves).toHaveLength(1);
		h.saves[0].release();
		await turns();
		// a has landed and b's save has not started yet, or is out.
		expect(h.switches.pending()).toBe(true);
		await vi.waitFor(() => expect(h.saves).toHaveLength(2));
		h.saves[1].release();
		await h.switches.drained();
		expect(h.switches.pending()).toBe(false);
		expect(h.stored()).toEqual(['a', 'b']);
		expect(h.changes()).toBeGreaterThan(0);
	});

	it('drain only once the waiting press has saved', async () => {
		const h = held();
		void h.switches.toggle('a');
		void h.switches.toggle('b');
		let drained = false;
		const done = h.switches.drained().then(() => (drained = true));
		await turns();
		h.saves[0].release();
		await vi.waitFor(() => expect(h.saves).toHaveLength(2));
		expect(drained).toBe(false);
		h.saves[1].release();
		await done;
		expect(h.stored()).toEqual(['a', 'b']);
	});

	it('drain at once with nothing pressed', async () => {
		await held().switches.drained();
	});
});

describe('a press that waited, with the rows unread after the save before it', () => {
	it('is sent for the backend to decide, not dropped as drawn locked', async () => {
		// a is off, b the last on and drawn locked.
		let rows = [
			{ id: 'a', on: false, locked: false },
			{ id: 'b', on: true, locked: true }
		] as SourceRow[];
		let stored: string[] = ['a'];
		const saves: { off: string[]; release: () => void }[] = [];
		let nudged = 0;
		const switches = createSwitches({
			rows: () => rows,
			draw: (next) => (rows = next),
			nudge: () => (nudged += 1),
			waiting: () => {},
			saveOff: (off) =>
				new Promise<void>((resolve) =>
					saves.push({
						off,
						release: () => {
							stored = off;
							resolve();
						}
					})
				),
			storedOff: () => stored,
			failed: () => {},
			// The rows cannot be read: b stays drawn locked.
			reread: async () => false
		});
		void switches.toggle('a');
		// b pressed off while a's save is out: it waits.
		void switches.toggle('b');
		await turns();
		saves[0].release();
		await vi.waitFor(() => expect(saves).toHaveLength(2));
		expect(saves[1].off).toEqual(['b']);
		expect(nudged).toBe(0);
		saves[1].release();
		await switches.drained();
		expect(stored).toEqual(['b']);
	});
});

describe('a press whose switch cannot be drawn', () => {
	it('is still saved, the throw logged once, and leaves no switch drawn as pressed', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const rows = ['a', 'b'].map((id) => ({ id, on: true, locked: false }) as SourceRow);
			let stored: string[] = [];
			const switches = createSwitches({
				rows: () => rows,
				draw: () => {
					throw new Error('the page is gone');
				},
				nudge: () => {},
				waiting: () => {},
				saveOff: async (off) => {
					stored = off;
				},
				storedOff: () => stored,
				failed: () => {},
				reread: async () => true
			});
			await expect(switches.toggle('a')).resolves.toBeUndefined();
			await switches.drained();
			expect(stored).toEqual(['a']);
			expect(switches.flips).toEqual({});
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('a press whose waiting cannot be drawn', () => {
	it('is still decided and saved once the save before it lands, each throw logged', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			let rows = ['a', 'b', 'c'].map((id) => ({ id, on: true, locked: false }) as SourceRow);
			let stored: string[] = [];
			const saves: { off: string[]; release: () => void }[] = [];
			const switches = createSwitches({
				rows: () => rows,
				draw: (next) => (rows = next),
				nudge: () => {},
				waiting: () => {
					throw new Error('the page is gone');
				},
				saveOff: (off) =>
					new Promise<void>((resolve) =>
						saves.push({
							off,
							release: () => {
								stored = off;
								resolve();
							}
						})
					),
				storedOff: () => stored,
				failed: () => {},
				reread: async () => true
			});
			void switches.toggle('a');
			// Pressed off while a's save is out: b waits, and drawing that
			// it waits throws.
			const b = switches.toggle('b');
			await turns();
			saves[0].release();
			await vi.waitFor(() => expect(saves).toHaveLength(2));
			saves[1].release();
			await expect(b).resolves.toBeUndefined();
			await switches.drained();
			expect(stored).toEqual(['a', 'b']);
			// Marked waiting, then no longer: each throw logged.
			expect(logged).toHaveBeenCalledTimes(2);
			expect(
				logged.mock.calls.every((c) => String(c[0]).startsWith('sources: a waiting switch'))
			).toBe(true);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('a waiting press refused as locked whose saying so throws', () => {
	it('leaves no switch drawn as pressed, the throw logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			let rows = [
				{ id: 'a', on: true, locked: false },
				{ id: 'b', on: false, locked: false }
			] as SourceRow[];
			let stored: string[] = ['b'];
			const saves: { off: string[]; release: () => void }[] = [];
			const switches = createSwitches({
				rows: () => rows,
				draw: (next) => (rows = next),
				nudge: () => {
					throw new Error('the page is gone');
				},
				waiting: () => {},
				saveOff: (off) =>
					new Promise<void>((resolve) =>
						saves.push({
							off,
							release: () => {
								stored = off;
								resolve();
							}
						})
					),
				storedOff: () => stored,
				failed: () => {},
				reread: async () => true
			});
			// b pressed on, its save out, then pressed off: that press waits.
			void switches.toggle('b');
			const off = switches.toggle('b');
			await turns();
			// The rows read after the save say b may not be switched off.
			rows = rows.map((r) => (r.id === 'b' ? { ...r, locked: true } : r));
			saves[0].release();
			await off.catch(() => {});
			await switches.drained();
			expect(switches.flips).toEqual({});
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});
