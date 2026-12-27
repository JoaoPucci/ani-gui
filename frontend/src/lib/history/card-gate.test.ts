import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fakeStep } from '../../test/steps-fake';
import {
	cardGate,
	gateAsks,
	independentOfSource,
	type CardGate,
	type GateFacts
} from './card-gate';
import { askedCounts, askedMatches, continueGates } from './continue-gates';

// Whether a Continue card asks where it goes now, waits for its show's
// check, or is drawn without a number ("Next episode"), from what is
// known of its row. The card never names an episode it would then
// change: it asks only once the answer cannot move, and a card drawn
// without a number stays so.

const FACTS = ['sourcesOn', 'independent', 'held', 'landed', 'givenUp', 'read'] as const;
const LATCHED = [undefined, 'asks', 'asks-uncounted', 'unsure'] as const;

/** Every combination of the facts, and of the gate a card was first
 *  drawn by: the gate's whole input space. */
function everyFacts(): GateFacts[] {
	const all: GateFacts[] = [];
	for (const latched of LATCHED)
		for (let bits = 0; bits < 1 << FACTS.length; bits++) {
			const f = Object.fromEntries(FACTS.map((k, i) => [k, (bits & (1 << i)) !== 0]));
			all.push({ ...(f as unknown as GateFacts), latched });
		}
	return all;
}

describe('cardGate, over its whole input space', () => {
	const all = everyFacts();
	const fresh = all.filter((f) => f.latched === undefined);

	it('covers two hundred and fifty-six combinations', () => {
		expect(all).toHaveLength(256);
	});

	/** Whether a row asked without the count still is one the count
	 *  cannot move. */
	const stillUncounted = (f: GateFacts) => !f.sourcesOn && f.independent;

	it('a card keeps the gate it was first drawn by, whatever lands after', () => {
		// Named an episode, it never goes back to waiting; drawn without a
		// number, it stays so.
		for (const f of all.filter(
			(f) => f.latched !== undefined && (f.latched !== 'asks-uncounted' || stillUncounted(f))
		))
			expect(cardGate(f), JSON.stringify(f)).toBe(f.latched);
	});

	it('a card asked without the count whose row the count can now move asks with the count if its check landed, else names no number at once', () => {
		// Its row read again (renumbered, or its position moved), the
		// answer turns on the count now: asked without it, the card would
		// name an episode its click does not play. It names no number at
		// once, even while another read of its row is out: waiting would
		// draw it half, and "Next episode" is never wrong.
		for (const f of all.filter((f) => f.latched === 'asks-uncounted' && !stillUncounted(f)))
			expect(cardGate(f), JSON.stringify(f)).toBe(f.landed ? 'asks' : 'unsure');
	});

	it('a show waiting for its first airing answer waits, never drawn without a number', () => {
		for (const f of fresh.filter((f) => f.held))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('with the switch off, a row the source count cannot move asks at once, without the count, once its row was read', () => {
		for (const f of fresh.filter((f) => !f.held && !f.sourcesOn && f.independent && f.read))
			expect(cardGate(f), JSON.stringify(f)).toBe('asks-uncounted');
	});

	it('a row whose own read is still out is not taken as one the count cannot move', () => {
		for (const f of fresh.filter((f) => !f.held && f.independent && !f.read && !f.landed))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('with the switch on, a row the count cannot move still waits for its check', () => {
		for (const f of fresh.filter(
			(f) => !f.held && f.sourcesOn && f.independent && !f.landed && !f.givenUp
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('a card whose check landed asks with its count', () => {
		const counted = (f: GateFacts) => f.sourcesOn || !f.independent || !f.read;
		for (const f of fresh.filter((f) => !f.held && f.landed && counted(f)))
			expect(cardGate(f), JSON.stringify(f)).toBe('asks');
	});

	it('a card whose check is given up is drawn without a number once its row was read', () => {
		for (const f of fresh.filter(
			(f) => !f.held && !f.landed && f.givenUp && f.read && (f.sourcesOn || !f.independent)
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('unsure');
	});

	it('a card given up while its row is read again waits for that read', () => {
		for (const f of fresh.filter((f) => !f.held && !f.landed && f.givenUp && !f.read))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('a card waiting for its check, not given up, waits', () => {
		for (const f of fresh.filter(
			(f) => !f.held && !f.landed && !f.givenUp && (f.sourcesOn || !f.independent || !f.read)
		))
			expect(cardGate(f), JSON.stringify(f)).toBe('waits');
	});

	it('every combination falls under exactly one rule', () => {
		const uncounted = (f: GateFacts) => !f.sourcesOn && f.independent && f.read;
		const moved = (f: GateFacts) => f.latched === 'asks-uncounted' && !stillUncounted(f);
		const rules: ((f: GateFacts) => boolean)[] = [
			(f) => f.latched !== undefined && !moved(f),
			(f) => moved(f),
			(f) => f.latched === undefined && f.held,
			(f) => f.latched === undefined && !f.held && uncounted(f),
			(f) => f.latched === undefined && !f.held && !uncounted(f) && f.landed,
			(f) =>
				f.latched === undefined && !f.held && !uncounted(f) && !f.landed && f.givenUp && f.read,
			(f) =>
				f.latched === undefined && !f.held && !uncounted(f) && !f.landed && (!f.givenUp || !f.read)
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
		expect(independentOfSource(null, false)).toBe(true);
	});

	it('an episode left part-way is played again whatever the count', () => {
		expect(independentOfSource(5, true)).toBe(true);
	});

	it('a row watched to an episode depends on whether the source has the next', () => {
		expect(independentOfSource(10, false)).toBe(false);
		expect(independentOfSource(1, false)).toBe(false);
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
					fc.pre(independentOfSource(last, partWay));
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
		latched: () => undefined,
		read: () => true,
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

	it('reads part-way for the row and show it is about; a row watched to the aired count waits', () => {
		// Watched to the aired count, the card reads the episodes past it,
		// which can raise what has aired: its answer is not known until
		// its check.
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
				}
			})
		);
		expect(gates).toEqual({ a: 'asks-uncounted', b: 'waits' });
		expect(asked).toContainEqual(['A', 5]);
	});

	it("reads each row's latched gate and whether its row was read", () => {
		const rows = [
			{ id: 'a', ep_no: '5' },
			{ id: 'b', ep_no: 'special' },
			{ id: 'c', ep_no: '4' }
		];
		const gates = continueGates(
			rows,
			{ a: match('A'), b: match('B'), c: match('C') },
			read({
				leftPartWay: (k) => k === 'A',
				latched: (row) => (row === 'a' ? 'asks-uncounted' : undefined),
				read: (row) => row !== 'b',
				givenUp: () => true
			})
		);
		expect(gates).toEqual({ a: 'asks-uncounted', b: 'waits', c: 'unsure' });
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
