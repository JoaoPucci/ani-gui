// What a Continue card on Home is drawn as ($lib/history/card-state):
// the element, the look it is drawn from, its line, whether it is busy
// and what a click does, case by case. The exhaustive comparison with
// the documented rules is card-state-enumeration.test.ts.

import { describe, expect, it } from 'vitest';
import { cardBusy, cardState, drawnShow, type CardFacts } from './card-state';

const show = { id: 'k1' };
type Show = typeof show;

/** A matched card answered with episode 7, nothing else going on. */
const answered = (over: Partial<CardFacts<Show>> = {}): CardFacts<Show> => ({
	handoff: false,
	match: show,
	resumable: true,
	asked: true,
	episode: 7,
	stepsFailed: false,
	unsure: false,
	linked: false,
	checked: true,
	held: false,
	heldChecking: false,
	...over
});

describe('drawnShow', () => {
	it('draws the show it is matched to', () => {
		expect(drawnShow(show, () => false)).toBe(show);
	});

	it('draws a show still airing as one still being matched while it waits for its schedule', () => {
		expect(drawnShow(show, () => true)).toBeUndefined();
	});

	it('leaves a row being matched, or one matching failed, as it is, asking nothing of its airing', () => {
		const waits = () => {
			throw new Error('asked');
		};
		expect(drawnShow(undefined, waits)).toBeUndefined();
		expect(drawnShow(null, waits)).toBeNull();
	});
});

describe('cardState', () => {
	it('draws an answered card from its details, naming its episode, idle, a click playing', () => {
		expect(cardState(answered())).toEqual({
			element: 'button',
			drawn: show,
			untoldShow: null,
			nextLine: false,
			line: null,
			again: false,
			busy: false,
			checkAgain: false
		});
	});

	it('hands a card played through to its finale off, whatever else it knows', () => {
		expect(cardState(answered({ handoff: true })).element).toBe('handoff');
		expect(cardState(answered({ handoff: true, match: undefined })).element).toBe('handoff');
	});

	it('draws a card being matched inert and busy, with no match', () => {
		const s = cardState(
			answered({ match: undefined, resumable: false, asked: false, episode: null })
		);
		expect(s.element).toBe('loading');
		expect(s.drawn).toBeUndefined();
		expect(s.untoldShow).toBeNull();
		expect(s.busy).toBe(true);
	});

	it('sends a card whose matching failed to a search, drawn from its details', () => {
		const s = cardState(answered({ match: null, resumable: false, asked: false, episode: null }));
		expect(s.element).toBe('search');
		expect(s.drawn).toBeNull();
		expect(s.busy).toBe(false);
	});

	it('draws a matched card with no answer yet as before its match lands, a busy button', () => {
		const s = cardState(answered({ episode: null }));
		expect(s.element).toBe('button');
		expect(s.drawn).toBeUndefined();
		expect(s.untoldShow).toBeNull();
		expect(s.line).toBeNull();
		expect(s.busy).toBe(true);
		expect(s.checkAgain).toBe(false);
	});

	it('draws a card whose question failed from the look it has, saying it could not check', () => {
		const s = cardState(answered({ episode: null, stepsFailed: true }));
		expect(s.untoldShow).toBe(show);
		expect(s.line).toBe('unchecked');
		expect(s.again).toBe(true);
		expect(s.nextLine).toBe(false);
		expect(s.busy).toBe(false);
	});

	it('waits on a failed question it has not asked: a card that asks nothing yet is not unanswered', () => {
		const s = cardState(answered({ asked: false, episode: null, stepsFailed: true }));
		expect(s.untoldShow).toBeNull();
		expect(s.line).toBeNull();
		expect(s.busy).toBe(true);
	});

	it('draws a card given up as unsure from the look it has, "Next episode", idle', () => {
		const s = cardState(answered({ asked: false, episode: null, unsure: true, checked: false }));
		expect(s.untoldShow).toBe(show);
		expect(s.nextLine).toBe(true);
		expect(s.line).toBeNull();
		expect(s.again).toBe(false);
		expect(s.busy).toBe(false);
	});

	it('draws a card just linked, its check out, as the linked show, busy, naming no episode', () => {
		const s = cardState(answered({ episode: null, linked: true, checked: false }));
		expect(s.untoldShow).toBe(show);
		expect(s.line).toBeNull();
		expect(s.nextLine).toBe(false);
		expect(s.busy).toBe(true);
	});

	it('draws a linked card from its details once its check of the linked show is in', () => {
		const s = cardState(answered({ episode: null, linked: true, checked: true }));
		expect(s.untoldShow).toBeNull();
		expect(s.drawn).toBeUndefined();
	});

	it('says a linked card could not check once its question fails, waiting for nothing', () => {
		const s = cardState(
			answered({ episode: null, linked: true, checked: false, stepsFailed: true })
		);
		expect(s.line).toBe('unchecked');
		expect(s.busy).toBe(false);
	});

	it('keeps a linked card given up unsure, "Next episode", idle', () => {
		const s = cardState(
			answered({ asked: false, episode: null, linked: true, checked: false, unsure: true })
		);
		expect(s.nextLine).toBe(true);
		expect(s.busy).toBe(false);
	});

	it('names the episode an answer gives even while a later question fails', () => {
		const s = cardState(answered({ stepsFailed: true }));
		expect(s.untoldShow).toBeNull();
		expect(s.drawn).toBe(show);
		expect(s.line).toBeNull();
	});

	it('says a held episode cannot be played now, a click checking again', () => {
		const s = cardState(answered({ held: true }));
		expect(s.line).toBe('held');
		expect(s.again).toBe(true);
		expect(s.busy).toBe(false);
		expect(s.checkAgain).toBe(true);
	});

	it('says a held card is being checked again, busy, the "press" line gone', () => {
		const s = cardState(answered({ held: true, heldChecking: true }));
		expect(s.line).toBe('held-checking');
		expect(s.again).toBe(false);
		expect(s.busy).toBe(true);
		expect(s.checkAgain).toBe(true);
	});

	it('reads a check of a card no longer held as nothing: the card is drawn as answered', () => {
		expect(cardState(answered({ heldChecking: true }))).toEqual(cardState(answered()));
	});
});

describe('cardBusy', () => {
	const look = { image: null };
	const text = { show: 'A' };

	it('is busy while the look or the text is a placeholder', () => {
		expect(cardBusy({ busy: false }, { look: null, text })).toBe(true);
		expect(cardBusy({ busy: false }, { look, text: null })).toBe(true);
	});

	it('is busy when the state is, whatever its look', () => {
		expect(cardBusy({ busy: true }, { look, text })).toBe(true);
	});

	it('is idle once both are drawn and the state waits for nothing', () => {
		expect(cardBusy({ busy: false }, { look, text })).toBe(false);
	});
});
