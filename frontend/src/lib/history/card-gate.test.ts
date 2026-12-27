import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fakeStep } from '../../test/steps-fake';
import {
	askedCounts,
	askedMatches,
	cardGate,
	continueGates,
	gateAsks,
	independentOfSource,
	type CardGate,
	type GateFacts
} from './card-gate';

// Whether a Continue card asks where it goes now, waits for its show's
// check, or is drawn without a number ("Next episode"), from what is
// known of its row. The card never names an episode it would then
// change: it asks only once the answer cannot move, and a card drawn
// without a number stays so.

const FACTS = ['sourcesOn', 'independent', 'held', 'landed', 'givenUp', 'pinned'] as const;

/** Every combination of the facts: the gate's whole input space. */
function everyFacts(): GateFacts[] {
	const all: GateFacts[] = [];
	for (let bits = 0; bits < 1 << FACTS.length; bits++) {
		const f = Object.fromEntries(FACTS.map((k, i) => [k, (bits & (1 << i)) !== 0]));
		all.push(f as unknown as GateFacts);
	}
	return all;
}

describe('cardGate, over its whole input space', () => {
	const all = everyFacts();

	it('covers sixty-four combinations', () => {
		expect(all).toHaveLength(64);
	});

	it('a card drawn without a number stays so, whatever lands after', () => {
		for (const f of all.filter((f) => f.pinned))
			expect(cardGate(f), JSON.stringify(f)).toBe('unsure');
	});

	it('a show waiting for its first airing answer waits, never drawn without a number', () => {
		for (const f of all.filter((f) => !f.pinned && f.held))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('with the switch off, a row the source count cannot move asks at once, without the count', () => {
		for (const f of all.filter((f) => !f.pinned && !f.held && !f.sourcesOn && f.independent))
			expect(cardGate(f), JSON.stringify(f)).toBe('asks-uncounted');
	});

	it('with the switch on, a row the count cannot move still waits for its check', () => {
		for (const f of all.filter(
			(f) => !f.pinned && !f.held && f.sourcesOn && f.independent && !f.landed && !f.givenUp
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('a row whose check landed asks with the count it found', () => {
		for (const f of all.filter(
			(f) => !f.pinned && !f.held && f.landed && (f.sourcesOn || !f.independent)
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('asks');
	});

	it('a row whose check was given up before it landed is drawn without a number', () => {
		for (const f of all.filter(
			(f) => !f.pinned && !f.held && !f.landed && f.givenUp && (f.sourcesOn || !f.independent)
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('unsure');
	});

	it('anything else waits for its check', () => {
		for (const f of all.filter(
			(f) => !f.pinned && !f.held && !f.landed && !f.givenUp && (f.sourcesOn || !f.independent)
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('every combination falls under exactly one rule above', () => {
		const rules: ((f: GateFacts) => boolean)[] = [
			(f) => f.pinned,
			(f) => !f.pinned && f.held,
			(f) => !f.pinned && !f.held && !f.sourcesOn && f.independent,
			(f) => !f.pinned && !f.held && f.landed && (f.sourcesOn || !f.independent),
			(f) => !f.pinned && !f.held && !f.landed && f.givenUp && (f.sourcesOn || !f.independent),
			(f) => !f.pinned && !f.held && !f.landed && !f.givenUp && (f.sourcesOn || !f.independent)
		];
		for (const f of all)
			expect(
				rules.filter((r) => r(f)),
				JSON.stringify(f)
			).toHaveLength(1);
	});

	it('gateAsks is true for the two asking gates only', () => {
		const gates: CardGate[] = ['asks', 'asks-uncounted', 'waits', 'unsure'];
		expect(gates.filter(gateAsks)).toEqual(['asks', 'asks-uncounted']);
	});
});

describe('independentOfSource', () => {
	it('a row whose episode does not read as one starts at episode 1 whatever the count', () => {
		expect(independentOfSource(null, false, null)).toBe(true);
	});

	it('an episode left part-way is played again whatever the count', () => {
		expect(independentOfSource(5, true, null)).toBe(true);
	});

	it('a row watched to the aired edge replays it: the aired count binds below any source count', () => {
		expect(independentOfSource(11, false, 11)).toBe(true);
		expect(independentOfSource(10.5, false, 10)).toBe(true);
	});

	it('a row one short of the aired edge depends on whether the source has the next episode', () => {
		// Aired 11, history at 10: a source listing 10 replays 10, one
		// listing 11 goes on to it.
		expect(independentOfSource(10, false, 11)).toBe(false);
	});

	it('a finished show, or one with no aired count, depends on the source count', () => {
		expect(independentOfSource(10, false, null)).toBe(false);
		expect(independentOfSource(1, false, null)).toBe(false);
	});

	it('when it says independent, the backend answers the same episode for every source count', () => {
		fc.assert(
			fc.property(
				fc.option(fc.oneof(fc.integer({ min: 1, max: 60 }), fc.constantFrom(0.5, 7.5, 12.5)), {
					nil: null
				}),
				fc.boolean(),
				fc.option(fc.integer({ min: 0, max: 60 }), { nil: null }),
				fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }),
				fc.array(fc.option(fc.integer({ min: 0, max: 80 }), { nil: null }), {
					minLength: 1,
					maxLength: 6
				}),
				(last, partWay, aired, kitsu, sources) => {
					fc.pre(independentOfSource(last, partWay, aired));
					// The card's cap: the source count, else Kitsu's, stopped at
					// the aired count ($lib/detail/episode-caps resumeCap).
					const capOf = (source: number | null) => {
						const base = source ?? kitsu;
						if (aired === null) return base;
						return base === null ? aired : Math.min(base, aired);
					};
					const answer = (source: number | null) =>
						fakeStep({
							cap: capOf(source),
							last_watched: last,
							left_part_way: partWay,
							kitsu_id: 'k'
						}).resume.episode;
					const without = answer(null);
					for (const s of sources) expect(answer(s)).toBe(without);
				}
			)
		);
	});
});

const match = (id: string, episodes: number | null = 12): KitsuAnimeRef =>
	kitsuRefAnswer({
		id,
		slug: id,
		canonical_title: id,
		titles: {},
		episode_count: episodes,
		subtype: 'TV',
		status: 'finished',
		poster_image: null,
		start_date: null
	});

describe('continueGates', () => {
	const read = (over: Partial<Parameters<typeof continueGates>[2]> = {}) => ({
		sourcesOn: false,
		leftPartWay: () => false,
		aired: () => null,
		held: () => false,
		landed: () => false,
		givenUp: () => false,
		pinned: () => false,
		...over
	});

	it('gates each matched row from its own facts; unmatched rows have no gate', () => {
		const rows = [
			{ id: 'a', ep_no: '3' },
			{ id: 'b', ep_no: 'special' },
			{ id: 'c', ep_no: '4' },
			{ id: 'd', ep_no: '1' }
		];
		const gates = continueGates(
			rows,
			{ a: match('A'), b: match('B'), c: match('C'), d: null },
			read({ landed: (row) => row === 'c' })
		);
		expect(gates).toEqual({ a: 'waits', b: 'asks-uncounted', c: 'asks' });
	});

	it('reads part-way and the aired count for the row and show it is about', () => {
		const rows = [
			{ id: 'a', ep_no: '5' },
			{ id: 'b', ep_no: '11' }
		];
		const asked: [string, number][] = [];
		const gates = continueGates(
			rows,
			{ a: match('A'), b: match('B') },
			read({
				leftPartWay: (k, ep) => {
					asked.push([k, ep]);
					return k === 'A';
				},
				aired: (k) => (k === 'B' ? 11 : null)
			})
		);
		expect(gates).toEqual({ a: 'asks-uncounted', b: 'asks-uncounted' });
		expect(asked).toContainEqual(['A', 5]);
	});

	it('takes a row id as the row its own, whatever it reads as', () => {
		const gates = continueGates(
			[{ id: 'constructor', ep_no: '2' }],
			{ constructor: match('A') },
			read({ givenUp: () => true })
		);
		expect(Object.hasOwn(gates, 'constructor')).toBe(true);
		expect(gates.constructor).toBe('unsure');
	});
});

describe('askedMatches and askedCounts', () => {
	it('asks for the rows whose gate asks, and drops the count of a row asked without one', () => {
		const matches = { a: match('A'), b: match('B'), c: match('C'), d: null };
		const gates: Record<string, CardGate> = { a: 'asks', b: 'asks-uncounted', c: 'unsure' };
		expect(Object.keys(askedMatches(matches, gates)).sort()).toEqual(['a', 'b']);
		expect(askedCounts({ a: 10, b: 11, c: 9 }, gates)).toEqual({ a: 10, c: 9 });
	});
});
