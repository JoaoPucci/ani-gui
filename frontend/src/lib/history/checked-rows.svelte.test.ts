import { describe, expect, it } from 'vitest';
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
