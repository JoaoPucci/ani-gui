// Every reachable set of facts a Continue card can have, drawn by
// $lib/history/card-state and compared with a reference table written
// from the documented rules (docs/sources.md "Where Continue and Next
// go", and the cases #621, #642 and #648 describe), not from the code.
//
// The space is closed and small: three match states, nine booleans and
// an episode named or not, 3072 combinations, of which the ones the
// page can produce are kept (`reachable`). The constraints that rest on
// a module are pinned at their source at the end of this file, so a
// change there that opens a combination up fails here rather than
// drawing a card the table does not cover. Two rest on the page's own
// glue instead (a card asks only once matched, and names an episode
// only from that question's answer: `cardAsk` and `nextEpisode` in
// routes/+page.svelte), which the acceptance suite drives and nothing
// here can reach.
//
// Where the docs are silent the table follows the code and says so: a
// card linked to another show whose question fails says it could not
// check rather than staying busy (a failed question is no longer out).
// The look itself (which art, which remembered text) is the look
// book's, tested in look-book.test.ts.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { gateAsks, type CardGate } from './card-gate';
import { askedMatches } from './continue-gates';
import { cardHeld, type ShowOffers } from './continue-held';
import { resolveHistoryEntry } from './resolve';
import { cardState, type CardFacts } from './card-state';

const show = { id: 'k1' };
type Show = typeof show;

/** What the viewer meets on a card, as the docs describe it. */
interface Seen {
	element: 'handoff' | 'button' | 'loading' | 'search';
	/** The look it is drawn from: drawn with no match (`unmatched`: a
	 *  skeleton on a first visit, a remembered card's artwork and show,
	 *  naming no episode either way), the look it already shows else its
	 *  show's poster with its name (`kept`), or its own details. Not
	 *  drawn for a handoff. */
	look: 'unmatched' | 'kept' | 'details' | null;
	/** What its episode line says. */
	line: 'episode' | 'next' | 'unchecked' | 'held' | 'held-checking' | 'none';
	/** Its line says a press checks again. */
	again: boolean;
	busy: boolean;
	click: 'play' | 'check-again' | 'nothing' | 'search' | 'handoff';
}

const BOOLS = [false, true] as const;

/** The whole space, unconstrained. */
function* allFacts(): Generator<CardFacts<Show>> {
	for (const match of [undefined, null, show] as const)
		for (const resumable of BOOLS)
			for (const asked of BOOLS)
				for (const episode of [null, 7] as const)
					for (const stepsFailed of BOOLS)
						for (const unsure of BOOLS)
							for (const linked of BOOLS)
								for (const checked of BOOLS)
									for (const held of BOOLS)
										for (const heldChecking of BOOLS)
											for (const handoff of BOOLS)
												yield {
													handoff,
													match,
													resumable,
													asked,
													episode,
													stepsFailed,
													unsure,
													linked,
													checked,
													held,
													heldChecking
												};
}

/** Whether the page can hand `cardState` these facts. Each line names
 *  the code it rests on; those in a module are pinned below. */
function reachable(f: CardFacts<Show>): boolean {
	const matched = f.match !== undefined && f.match !== null;
	// A row has an episode to play exactly when it is matched
	// ($lib/history/resolve `kitsuEpisode`).
	if (f.resumable !== matched) return false;
	// Only a matched card asks where it goes, and it names an episode
	// only from that question's answer.
	if (f.asked && !matched) return false;
	if (f.episode !== null && !f.asked) return false;
	// A card given up as unsure asks nothing ($lib/history/card-gate).
	if (matched && f.unsure && f.asked) return false;
	// Only an episode it names can be held ($lib/history/continue-held
	// `cardHeld`), and only a matched card's.
	if (f.held && f.episode === null) return false;
	return true;
}

/** The reference: the documented rules, first that applies wins. */
const RULES: ReadonlyArray<{ rule: string; when: (f: CardFacts<Show>) => boolean; seen: Seen }> = [
	{
		rule: 'A row played through to its finale moves on to the next show’s page.',
		when: (f) => f.handoff,
		seen: {
			element: 'handoff',
			look: null,
			line: 'none',
			again: false,
			busy: false,
			click: 'handoff'
		}
	},
	{
		rule: 'Not matched yet (or an airing show waiting for its schedule): drawn as a card still being matched, naming no episode; a click does nothing.',
		when: (f) => f.match === undefined,
		seen: {
			element: 'loading',
			look: 'unmatched',
			line: 'none',
			again: false,
			busy: true,
			click: 'nothing'
		}
	},
	{
		rule: 'Matching failed: the row falls through to a search for its title.',
		when: (f) => f.match === null,
		seen: {
			element: 'search',
			look: 'details',
			line: 'episode',
			again: false,
			busy: false,
			click: 'search'
		}
	},
	{
		rule: 'Check given up and the episode turns on the count: the art it shows else the poster, its name, "Next episode", for the visit whatever lands after; its click works the episode out.',
		when: (f) => f.unsure,
		seen: {
			element: 'button',
			look: 'kept',
			line: 'next',
			again: false,
			busy: false,
			click: 'play'
		}
	},
	{
		rule: 'Its question failed: keeps the artwork it shows else the poster, names no episode, says it could not check; a click asks again.',
		when: (f) => f.episode === null && f.asked && f.stepsFailed,
		seen: {
			element: 'button',
			look: 'kept',
			line: 'unchecked',
			again: true,
			busy: false,
			click: 'play'
		}
	},
	{
		rule: 'Just linked to another show, its check out: drawn as the linked show, its artwork and name, busy, naming no episode (a failed question goes first: undocumented, as the code has it).',
		when: (f) => f.episode === null && f.linked && !f.checked,
		seen: {
			element: 'button',
			look: 'kept',
			line: 'none',
			again: false,
			busy: true,
			click: 'play'
		}
	},
	{
		rule: 'Matched, no answer yet: drawn as before its match lands, a busy button; a click starts the episode.',
		when: (f) => f.episode === null,
		seen: {
			element: 'button',
			look: 'unmatched',
			line: 'none',
			again: false,
			busy: true,
			click: 'play'
		}
	},
	{
		rule: 'Its episode cannot be played now, checked again: says it is checking, busy.',
		when: (f) => f.held && f.heldChecking,
		seen: {
			element: 'button',
			look: 'details',
			line: 'held-checking',
			again: false,
			busy: true,
			click: 'check-again'
		}
	},
	{
		rule: 'Its episode cannot be played now: says so, and that a press checks again.',
		when: (f) => f.held,
		seen: {
			element: 'button',
			look: 'details',
			line: 'held',
			again: true,
			busy: false,
			click: 'check-again'
		}
	},
	{
		rule: 'Answered: its details, naming its episode; a click plays it.',
		when: () => true,
		seen: {
			element: 'button',
			look: 'details',
			line: 'episode',
			again: false,
			busy: false,
			click: 'play'
		}
	}
];

function reference(f: CardFacts<Show>): { rule: string; seen: Seen } {
	const hit = RULES.find((r) => r.when(f));
	if (!hit) throw new Error('no rule');
	return { rule: hit.rule, seen: hit.seen };
}

/** What the page draws from `cardState`'s answer, as the viewer meets
 *  it: the projection +page.svelte renders, for a card whose look and
 *  text are drawn. While either is a placeholder the page draws the
 *  skeleton body with no line, and is busy whatever the state says
 *  (`cardBusy`, card-state.test.ts). */
function drawnFrom(f: CardFacts<Show>): Seen {
	const s = cardState(f);
	if (s.element === 'handoff')
		return {
			element: 'handoff',
			look: null,
			line: 'none',
			again: false,
			busy: false,
			click: 'handoff'
		};
	const look = s.untoldShow !== null ? 'kept' : s.drawn === undefined ? 'unmatched' : 'details';
	if (s.element === 'loading')
		return { element: 'loading', look, line: 'none', again: false, busy: true, click: 'nothing' };
	// The search link draws its look with the plain body: no held,
	// unchecked or "Next episode" line, no busy state.
	if (s.element === 'search')
		return {
			element: 'search',
			look,
			line: look === 'details' ? 'episode' : 'none',
			again: false,
			busy: false,
			click: 'search'
		};
	// The button's body: the held or unchecked line first, then "Next
	// episode", then the card's own text, which a card drawn with no match or a kept look
	// with no episode does not have.
	const line: Seen['line'] =
		s.line ?? (s.nextLine ? 'next' : look === 'details' ? 'episode' : 'none');
	return {
		element: 'button',
		look,
		line,
		again: s.again,
		busy: s.busy,
		click: s.checkAgain ? 'check-again' : 'play'
	};
}

describe('every reachable Continue card', () => {
	const cases = [...allFacts()];
	const kept = cases.filter(reachable);

	it('enumerates the whole space', () => {
		expect(cases).toHaveLength(3 * 2 ** 10);
		// Every rule of the table is met by some reachable card, so none
		// is dead and the filter leaves each documented state in play.
		const met = new Set(kept.map((f) => reference(f).rule));
		expect([...met].sort()).toEqual(RULES.map((r) => r.rule).sort());
	});

	it('is drawn as the documented rules say', () => {
		const wrong = kept
			.map((f) => ({ f, want: reference(f), got: drawnFrom(f) }))
			.filter(({ want, got }) => JSON.stringify(want.seen) !== JSON.stringify(got));
		expect(
			wrong
				.slice(0, 5)
				.map(({ f, want, got }) => ({ facts: f, rule: want.rule, want: want.seen, got }))
		).toEqual([]);
	});

	it('passes its own match through to the look it is drawn from', () => {
		for (const f of kept) {
			const s = cardState(f);
			if (s.untoldShow !== null) expect(s.untoldShow).toBe(f.match);
			if (s.drawn !== undefined) expect(s.drawn).toBe(f.match);
		}
	});

	it('names no episode and is busy while it waits for its answer', () => {
		for (const f of kept) {
			const seen = drawnFrom(f);
			if (seen.look === 'unmatched') {
				expect(seen.line).toBe('none');
				expect(seen.busy).toBe(true);
			}
		}
	});
});

// The constraints `reachable` filters on, each at the code it rests on.
describe('what the page can hand a card', () => {
	const entry = (ep_no: string, title: string): HistoryEntry => ({ id: 'r', ep_no, title });
	const kitsu = { id: 'k1', canonical_title: 'Show' } as KitsuAnimeRef;

	it('has an episode to play exactly when the row is matched', () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), fc.boolean(), (ep, title, matched) => {
				const target = resolveHistoryEntry(entry(ep, title), matched ? kitsu : null);
				expect(target.kitsuEpisode !== null).toBe(matched);
			})
		);
	});

	it('holds no card that names no episode', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 0, max: 30 }),
				(from, span) => {
					// Every episode from `from` on withheld: a card naming one is held.
					const book: ShowOffers = {
						k1: {
							offered: { alsoPlayable: [], withheld: [{ from, to: from + span }], joined: [] },
							extras: []
						}
					};
					expect(cardHeld(book, 'k1', from)).toBe(true);
					expect(cardHeld(book, 'k1', null)).toBe(false);
				}
			)
		);
	});

	it('asks nothing for a card given up as unsure', () => {
		expect(gateAsks('unsure')).toBe(false);
		const gates: Record<string, CardGate> = { r: 'unsure' };
		expect(askedMatches({ r: kitsu }, gates)).toEqual({});
	});
});
