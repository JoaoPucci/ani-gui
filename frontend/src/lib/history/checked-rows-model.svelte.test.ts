import { describe, it } from 'vitest';
import fc from 'fast-check';
import { CheckedRows } from './checked-rows.svelte';

// CheckedRows held to a reference model over sampled interleavings of what
// Home, the show page and the download dialogs do to it: a row starts to
// wait, a pill is pressed, a row is forgotten, given up, checked, the
// page goes, a bound passes, something kept is held for a row, a wait
// begins.
//
// The model is the class's documentation written as per-row states: a
// row is idle, waiting on a bound (its own, or a press's), given up, or
// checked, and the page is there or gone. One bound runs for a row until
// it passes, the row is checked, or the row is forgotten; a press's
// bound gives way to the row's own unless the row is given up; past a
// bound a row is given up, unless what was kept for it checks it. Waits
// end when the row is checked or given up.

const ROWS = ['a', 'b', 'c'] as const;
type Row = (typeof ROWS)[number];

type Bound = 'none' | 'press' | 'own' | 'spent';

interface RowModel {
	checked: boolean;
	givenUp: boolean;
	bound: Bound;
	/** Which bound of the row is the running one. */
	epoch: number;
	/** Something kept is held for the row. */
	held: boolean;
}

interface Timer {
	row: Row;
	epoch: number;
	live: boolean;
}

interface Model {
	rows: Record<Row, RowModel>;
	ended: boolean;
	timers: Timer[];
	/** The waits begun, by row, and whether each has ended. */
	waits: { row: Row; ended: boolean }[];
	/** The scheduler's cancellers cancel; without, a bound fires anyway. */
	cancels: boolean;
	/** The page checks rows from what was kept. */
	keeps: boolean;
}

interface Real {
	rows: CheckedRows;
	timers: { fn: () => void; live: boolean }[];
	waits: boolean[];
	/** The rows something kept is held for. */
	held: Set<string>;
}

const running = (r: RowModel) => r.bound === 'press' || r.bound === 'own';

function settle(m: Model, row: Row): void {
	for (const w of m.waits) if (w.row === row) w.ended = true;
}

function cancel(m: Model, row: Row): void {
	if (!m.cancels) return;
	const r = m.rows[row];
	for (const t of m.timers) if (t.row === row && t.epoch === r.epoch) t.live = false;
}

function bound(m: Model, row: Row, kind: 'press' | 'own'): void {
	const r = m.rows[row];
	r.epoch += 1;
	r.bound = kind;
	m.timers.push({ row, epoch: r.epoch, live: true });
}

function checked(m: Model, row: Row): void {
	const r = m.rows[row];
	if (running(r)) {
		cancel(m, row);
		r.bound = 'spent';
	}
	r.checked = true;
	r.givenUp = false;
	settle(m, row);
}

const model = {
	start(m: Model, row: Row): void {
		const r = m.rows[row];
		if (m.ended || r.checked) return;
		if (r.bound === 'press' && !r.givenUp) {
			cancel(m, row);
			r.bound = 'none';
		}
		if (r.bound === 'none') bound(m, row, 'own');
	},
	pressed(m: Model, row: Row): void {
		const r = m.rows[row];
		if (!m.ended && !r.checked && r.bound === 'none') bound(m, row, 'press');
	},
	forget(m: Model, row: Row): void {
		const r = m.rows[row];
		if (running(r)) cancel(m, row);
		Object.assign(r, { checked: false, givenUp: false, bound: 'none' });
	},
	giveUp(m: Model, row: Row): void {
		const r = m.rows[row];
		if (m.ended || r.checked) return;
		r.givenUp = true;
		settle(m, row);
	},
	mark: checked,
	end(m: Model): void {
		m.ended = true;
		if (m.cancels) for (const t of m.timers) t.live = false;
	},
	fire(m: Model, k: number): void {
		const live = m.timers.filter((t) => t.live);
		if (live.length === 0) return;
		const t = live[k % live.length];
		t.live = false;
		const r = m.rows[t.row];
		if (m.ended || t.epoch !== r.epoch || !running(r)) return;
		r.bound = 'spent';
		if (m.keeps && r.held) {
			r.held = false;
			checked(m, t.row);
			return;
		}
		r.givenUp = true;
		settle(m, t.row);
	},
	hold(m: Model, row: Row): void {
		m.rows[row].held = true;
	},
	when(m: Model, row: Row): void {
		const r = m.rows[row];
		m.waits.push({ row, ended: r.checked || r.givenUp });
	}
};

/** Lets every wait that has ended say so. */
async function settled(): Promise<void> {
	for (let i = 0; i < 3; i++) await Promise.resolve();
}

async function compare(m: Model, real: Real, did: string): Promise<void> {
	await settled();
	for (const row of ROWS) {
		const r = m.rows[row];
		if (real.rows.has(row) !== r.checked)
			throw new Error(`${did}: row ${row} checked ${real.rows.has(row)}, model ${r.checked}`);
		if (real.rows.givenUp(row) !== r.givenUp)
			throw new Error(`${did}: row ${row} given up ${real.rows.givenUp(row)}, model ${r.givenUp}`);
	}
	const live = real.timers.filter((t) => t.live).length;
	const expected = m.timers.filter((t) => t.live).length;
	if (live !== expected) throw new Error(`${did}: ${live} bounds scheduled, model ${expected}`);
	m.waits.forEach((w, i) => {
		if (real.waits[i] !== w.ended)
			throw new Error(`${did}: wait ${i} on ${w.row} ended ${real.waits[i]}, model ${w.ended}`);
	});
}

type Step = fc.AsyncCommand<Model, Real>;

class OnRow implements Step {
	constructor(
		readonly op: 'start' | 'pressed' | 'forget' | 'giveUp' | 'mark' | 'hold' | 'when',
		readonly row: Row
	) {}
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		model[this.op](m, this.row);
		if (this.op === 'hold') {
			real.held.add(this.row);
		} else if (this.op === 'when') {
			const i = real.waits.push(false) - 1;
			void real.rows.when(this.row).then(() => (real.waits[i] = true));
		} else {
			real.rows[this.op](this.row);
		}
		await compare(m, real, this.toString());
	}
	toString = () => `${this.op}(${this.row})`;
}

class End implements Step {
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		model.end(m);
		real.rows.end();
		await compare(m, real, this.toString());
	}
	toString = () => 'end()';
}

class Fire implements Step {
	constructor(readonly k: number) {}
	check = () => true;
	async run(m: Model, real: Real): Promise<void> {
		model.fire(m, this.k);
		const live = real.timers.filter((t) => t.live);
		if (live.length > 0) {
			const t = live[this.k % live.length];
			t.live = false;
			t.fn();
		}
		await compare(m, real, this.toString());
	}
	toString = () => `fire(${this.k})`;
}

const row = fc.constantFrom(...ROWS);
const steps = fc.commands(
	[
		...(['start', 'pressed', 'forget', 'giveUp', 'mark', 'hold', 'when'] as const).map((op) =>
			row.map((r) => new OnRow(op, r))
		),
		fc.constant(new End()),
		fc.nat({ max: 5 }).map((k) => new Fire(k))
	],
	{ maxCommands: 30, size: 'max' }
);

function setup(cancels: boolean, keeps: boolean): { model: Model; real: Real } {
	const timers: Real['timers'] = [];
	const held = new Set<string>();
	const after = (fn: () => void) => {
		const t = { fn, live: true };
		timers.push(t);
		return cancels ? () => void (t.live = false) : undefined;
	};
	// Home's held land ($lib/history/kept-lands): it checks the row from
	// what was kept, once, and says whether it did.
	const rows: CheckedRows = new CheckedRows(
		after,
		keeps
			? (r) => {
					if (!held.delete(r)) return false;
					rows.mark(r);
					return true;
				}
			: undefined
	);
	const real: Real = { rows, timers, waits: [], held };
	const fresh = (): RowModel => ({
		checked: false,
		givenUp: false,
		bound: 'none',
		epoch: 0,
		held: false
	});
	return {
		model: {
			rows: { a: fresh(), b: fresh(), c: fresh() },
			ended: false,
			timers: [],
			waits: [],
			cancels,
			keeps
		},
		real
	};
}

describe('CheckedRows against its model', () => {
	it('agrees with the model over sampled interleavings, whether or not bounds cancel and rows are checked from what was kept', async () => {
		await fc.assert(
			fc.asyncProperty(fc.boolean(), fc.boolean(), steps, async (cancels, keeps, cmds) => {
				await fc.asyncModelRun(() => setup(cancels, keeps), cmds);
			}),
			{ numRuns: 1000 }
		);
	});
});
