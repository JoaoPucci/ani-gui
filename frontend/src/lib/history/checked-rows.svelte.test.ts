import { describe, expect, it, vi } from 'vitest';
import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { CheckedRows, askedMatches, cardWaits } from './checked-rows.svelte';

// The Continue rows whose check has landed: a card names no episode,
// and its pill names none, before its own does.

const match = (id: string): KitsuAnimeRef =>
	kitsuRefAnswer({
		id,
		slug: id,
		canonical_title: id,
		titles: {},
		episode_count: 12,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});

/** A scheduler the test fires by hand. */
function bounds() {
	const due: (() => void)[] = [];
	return {
		after: (fn: () => void) => void due.push(fn),
		fire: () => due.splice(0).forEach((f) => f()),
		due
	};
}

describe("CheckedRows' bound", () => {
	it('is the check bound by default', () => {
		vi.useFakeTimers();
		try {
			const rows = new CheckedRows();
			rows.start('a');
			vi.advanceTimersByTime(CHECK_BOUND_MS - 1);
			expect(rows.givenUp('a')).toBe(false);
			vi.advanceTimersByTime(1);
			expect(rows.givenUp('a')).toBe(true);
			rows.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('never gives up a check the backend answers with its own timeout, past its flags wait', () => {
		// The backend answers a stalled walk once its deadline (a minute)
		// has passed, counted from when the request reached it and waited
		// up to three seconds for the launch's flags; its own test lets
		// that answer land a second late. Sent at 0, it lands at 64 s:
		// the card never says it could not check.
		vi.useFakeTimers();
		try {
			const rows = new CheckedRows();
			rows.start('a');
			vi.advanceTimersByTime(60_000 + 3_000 + 1_000);
			expect(rows.givenUp('a')).toBe(false);
			rows.mark('a');
			vi.advanceTimersByTime(60_000);
			expect(rows.givenUp('a')).toBe(false);
			rows.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('clears the default bound of a row whose check landed, leaving no timer behind', () => {
		vi.useFakeTimers();
		try {
			const rows = new CheckedRows();
			rows.start('a');
			expect(vi.getTimerCount()).toBe(1);
			rows.mark('a');
			expect(vi.getTimerCount()).toBe(0);
			rows.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('gives a row up once its check has been out past the bound, and ends its waits', async () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		let waited = false;
		void rows.when('a').then(() => (waited = true));
		rows.start('a');
		expect(rows.givenUp('a')).toBe(false);
		b.fire();
		expect(rows.givenUp('a')).toBe(true);
		expect(rows.has('a')).toBe(false);
		await Promise.resolve();
		expect(waited).toBe(true);
		// A wait begun once it is given up ends at once.
		let late = false;
		await rows.when('a').then(() => (late = true));
		expect(late).toBe(true);
	});

	it('gives up nothing once the page has gone, and bounds nothing more', () => {
		const cancelled: string[] = [];
		const due: (() => void)[] = [];
		// A scheduler whose bounds still fire once cancelled.
		const after = (fn: () => void) => {
			due.push(fn);
			const n = String(due.length);
			return () => void cancelled.push(n);
		};
		const rows = new CheckedRows(after);
		let waited = false;
		void rows.when('a').then(() => (waited = true));
		rows.start('a');
		rows.start('b');
		rows.end();
		expect(cancelled).toEqual(['1', '2']);
		for (const f of due) f();
		expect(rows.givenUp('a')).toBe(false);
		expect(rows.givenUp('b')).toBe(false);
		rows.start('c');
		expect(due).toHaveLength(2);
		return Promise.resolve().then(() => expect(waited).toBe(false));
	});

	it('never gives up a row whose check landed in time', () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		rows.start('a');
		rows.mark('a');
		b.fire();
		expect(rows.givenUp('a')).toBe(false);
	});

	it('takes a row given up as checked once its check lands', () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		rows.start('a');
		b.fire();
		expect(rows.givenUp('a')).toBe(true);
		rows.mark('a');
		expect(rows.givenUp('a')).toBe(false);
		expect(rows.has('a')).toBe(true);
	});

	it('bounds each row once, however often it starts, and a row it never started not at all', () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		rows.start('a');
		rows.start('a');
		expect(b.due).toHaveLength(1);
		b.fire();
		expect(rows.givenUp('b')).toBe(false);
	});

	it('gives up exactly the rows started, past their bound, and not checked', () => {
		const op = fc.oneof(
			fc.record({ kind: fc.constant('start' as const), row: fc.constantFrom('a', 'b', 'c') }),
			fc.record({ kind: fc.constant('mark' as const), row: fc.constantFrom('a', 'b', 'c') }),
			fc.record({ kind: fc.constant('fire' as const), row: fc.constant('') })
		);
		fc.assert(
			fc.property(fc.array(op, { maxLength: 20 }), (ops) => {
				const b = bounds();
				const rows = new CheckedRows(b.after);
				const started = new Set<string>();
				const past = new Set<string>();
				const marked = new Set<string>();
				for (const o of ops) {
					if (o.kind === 'start') {
						if (!started.has(o.row) && !marked.has(o.row)) started.add(o.row);
						rows.start(o.row);
					} else if (o.kind === 'mark') {
						marked.add(o.row);
						rows.mark(o.row);
					} else {
						for (const r of started) past.add(r);
						b.fire();
					}
				}
				for (const r of ['a', 'b', 'c'])
					expect(rows.givenUp(r)).toBe(past.has(r) && !marked.has(r));
			})
		);
	});
});

describe("CheckedRows' bound, with what was kept", () => {
	it('checks a row from what was kept past its bound rather than giving it up, and gives up one with nothing kept', () => {
		const b = bounds();
		const landed: string[] = [];
		const rows: CheckedRows = new CheckedRows(b.after, (row) => {
			if (row !== 'kept') return false;
			landed.push(row);
			rows.mark(row);
			return true;
		});
		rows.start('kept');
		rows.start('none');
		b.fire();
		expect(landed).toEqual(['kept']);
		expect(rows.has('kept')).toBe(true);
		expect(rows.givenUp('kept')).toBe(false);
		expect(rows.givenUp('none')).toBe(true);
	});
});

describe('CheckedRows.forget', () => {
	it('takes a checked row as unchecked, to be bounded again once its new check is sent', () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		rows.start('a');
		rows.mark('a');
		rows.forget('a');
		expect(rows.has('a')).toBe(false);
		rows.start('a');
		expect(b.due).toHaveLength(2);
		b.fire();
		expect(rows.givenUp('a')).toBe(true);
	});

	it("gives up nothing past a bound that ran for the row's former check", () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		rows.start('a');
		rows.forget('a');
		b.fire();
		expect(rows.givenUp('a')).toBe(false);
	});

	it('cancels the bound running for the row, and takes back that it was given up', () => {
		const cancelled: string[] = [];
		let fire: (() => void) | null = null;
		const rows = new CheckedRows((fn) => {
			fire = fn;
			return () => cancelled.push('a');
		});
		rows.start('a');
		rows.forget('a');
		expect(cancelled).toEqual(['a']);
		rows.start('a');
		fire!();
		expect(rows.givenUp('a')).toBe(true);
		rows.forget('a');
		expect(rows.givenUp('a')).toBe(false);
	});

	it('gives up exactly the rows started since they were last forgotten, past their bound, and not checked', () => {
		const row = fc.constantFrom('a', 'b', 'c');
		const op = fc.oneof(
			fc.record({ kind: fc.constant('start' as const), row }),
			fc.record({ kind: fc.constant('mark' as const), row }),
			fc.record({ kind: fc.constant('forget' as const), row }),
			fc.record({ kind: fc.constant('fire' as const), row: fc.constant('') })
		);
		fc.assert(
			fc.property(fc.array(op, { maxLength: 24 }), (ops) => {
				const b = bounds();
				const rows = new CheckedRows(b.after);
				const started = new Set<string>();
				const pending = new Set<string>();
				const past = new Set<string>();
				const marked = new Set<string>();
				for (const o of ops) {
					if (o.kind === 'start') {
						if (!started.has(o.row) && !marked.has(o.row)) {
							started.add(o.row);
							pending.add(o.row);
						}
						rows.start(o.row);
					} else if (o.kind === 'mark') {
						marked.add(o.row);
						pending.delete(o.row);
						rows.mark(o.row);
					} else if (o.kind === 'forget') {
						for (const s of [started, pending, past, marked]) s.delete(o.row);
						rows.forget(o.row);
					} else {
						for (const r of pending) past.add(r);
						pending.clear();
						b.fire();
					}
				}
				for (const r of ['a', 'b', 'c']) {
					expect(rows.givenUp(r)).toBe(past.has(r) && !marked.has(r));
					expect(rows.has(r)).toBe(marked.has(r));
				}
			})
		);
	});
});

describe('CheckedRows.giveUp', () => {
	it('gives a row up at once, ending its waits, before any bound', async () => {
		const b = bounds();
		const rows = new CheckedRows(b.after);
		const waited = rows.when('a');
		rows.giveUp('a');
		expect(rows.givenUp('a')).toBe(true);
		await waited;
		expect(b.due).toHaveLength(0);
	});

	it('gives up no row whose check landed, and none once the page has gone', () => {
		const rows = new CheckedRows(bounds().after);
		rows.mark('a');
		rows.giveUp('a');
		expect(rows.givenUp('a')).toBe(false);
		rows.end();
		rows.giveUp('b');
		expect(rows.givenUp('b')).toBe(false);
	});

	it('takes a row given up as checked once its check lands, and as unchecked once forgotten', () => {
		const rows = new CheckedRows(bounds().after);
		rows.giveUp('a');
		rows.mark('a');
		expect(rows.givenUp('a')).toBe(false);
		expect(rows.has('a')).toBe(true);
		rows.forget('a');
		rows.giveUp('a');
		rows.forget('a');
		expect(rows.givenUp('a')).toBe(false);
	});

	it('leaves a row given up exactly when its check has not landed and the page is still there', () => {
		const step = fc.oneof(
			fc.constant('mark' as const),
			fc.constant('forget' as const),
			fc.constant('start' as const),
			fc.constant('end' as const)
		);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 8 }), (steps) => {
				const rows = new CheckedRows(bounds().after);
				let ended = false;
				for (const s of steps) {
					if (s === 'end') {
						ended = true;
						rows.end();
					} else rows[s]('a');
				}
				rows.giveUp('a');
				expect(rows.givenUp('a')).toBe(!ended && !rows.has('a'));
			})
		);
	});
});

describe('CheckedRows', () => {
	it('knows a row once its check landed, and no other', () => {
		const rows = new CheckedRows();
		expect(rows.has('a')).toBe(false);
		rows.mark('a');
		expect(rows.has('a')).toBe(true);
		expect(rows.has('b')).toBe(false);
	});

	it('answers a wait once the row is checked, and at once for one that is', async () => {
		const rows = new CheckedRows();
		const order: string[] = [];
		const waited = rows.when('a').then(() => order.push('a'));
		await Promise.resolve();
		expect(order).toEqual([]);
		rows.mark('b');
		await Promise.resolve();
		expect(order).toEqual([]);
		rows.mark('a');
		await waited;
		expect(order).toEqual(['a']);
		await rows.when('a');
		await rows.when('b');
	});

	it('answers every wait on the row', async () => {
		const rows = new CheckedRows();
		const both = Promise.all([rows.when('a'), rows.when('a')]);
		rows.mark('a');
		await both;
	});
});

describe('askedMatches', () => {
	it('keeps the matched rows whose check landed and whose show is not held', () => {
		const matches = { a: match('ka'), b: match('kb'), c: match('kc'), d: null, e: undefined };
		const asked = askedMatches(
			matches,
			(id) => id !== 'b',
			(m) => m.id === 'kc'
		);
		expect(asked).toEqual({ a: match('ka') });
	});

	it('keeps exactly the rows that are matched, checked and not held, whatever their ids', () => {
		fc.assert(
			fc.property(
				fc.dictionary(
					fc.string({ minLength: 1 }).filter((k) => k !== '__proto__'),
					fc.record({ matched: fc.boolean(), checked: fc.boolean(), held: fc.boolean() })
				),
				(rows) => {
					const matches = Object.fromEntries(
						Object.entries(rows).map(([id, r]) => [id, r.matched ? match(`k${id}`) : null])
					);
					const asked = askedMatches(
						matches,
						(id) => rows[id].checked,
						(m) => rows[m.id.slice(1)].held
					);
					const expected = Object.entries(rows)
						.filter(([, r]) => r.matched && r.checked && !r.held)
						.map(([id]) => id)
						.sort();
					expect(Object.keys(asked).sort()).toEqual(expected);
				}
			)
		);
	});
});

describe('cardWaits', () => {
	it('waits while the show waits for its airing, or until the check has landed', () => {
		fc.assert(
			fc.property(
				fc.option(fc.boolean(), { nil: undefined }),
				fc.option(fc.boolean(), { nil: undefined }),
				(held, checked) => {
					const waits = cardWaits({
						held: held === undefined ? undefined : () => held,
						checked: checked === undefined ? undefined : () => checked
					});
					expect(waits('a', match('ka'))).toBe(held === true || checked === false);
				}
			)
		);
	});
});
