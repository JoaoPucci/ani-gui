import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { stepsEnabled, switchGate, switchRefuses, type StepFacts } from './step-enabled';
import { deadEnd, type EpisodeStanding } from './reload-offer';

const open: StepFacts = {
	episodic: true,
	previousOpen: true,
	nextOpen: true,
	unanswered: false,
	switching: false,
	previousRefused: false,
	nextRefused: false
};

const facts = fc.record({
	episodic: fc.boolean(),
	previousOpen: fc.boolean(),
	nextOpen: fc.boolean(),
	unanswered: fc.boolean(),
	switching: fc.boolean(),
	previousRefused: fc.boolean(),
	nextRefused: fc.boolean()
});

describe('stepsEnabled', () => {
	it('takes both steps with somewhere to go and nothing in the way', () => {
		expect(stepsEnabled(open)).toEqual({ previous: true, next: true });
	});

	it('takes no step with nowhere to go', () => {
		expect(stepsEnabled({ ...open, previousOpen: false, nextOpen: false })).toEqual({
			previous: false,
			next: false
		});
	});

	it('takes no step on an entry not known to be one of several episodes', () => {
		expect(stepsEnabled({ ...open, episodic: false })).toEqual({ previous: false, next: false });
		expect(stepsEnabled({ ...open, episodic: false, unanswered: true })).toEqual({
			previous: false,
			next: false
		});
	});

	it('takes a press that asks again, or waits, while where the steps go is not in', () => {
		expect(
			stepsEnabled({ ...open, previousOpen: false, nextOpen: false, unanswered: true })
		).toEqual({ previous: true, next: true });
	});

	it('takes no press to ask again while a switch is on its way or would refuse it', () => {
		const unanswered = { ...open, previousOpen: false, nextOpen: false, unanswered: true };
		expect(stepsEnabled({ ...unanswered, switching: true })).toEqual({
			previous: false,
			next: false
		});
		expect(stepsEnabled({ ...unanswered, previousRefused: true, nextRefused: true })).toEqual({
			previous: false,
			next: false
		});
	});

	it('takes a step with somewhere open to go only with no switch on its way and its episode not refused', () => {
		expect(stepsEnabled({ ...open, switching: true }).next).toBe(false);
		expect(stepsEnabled({ ...open, nextRefused: true }).next).toBe(false);
	});

	it('holds both steps while a switch is on its way', () => {
		expect(stepsEnabled({ ...open, switching: true })).toEqual({ previous: false, next: false });
	});

	it('holds a step whose episode the switch would refuse, and that step alone', () => {
		expect(stepsEnabled({ ...open, previousRefused: true })).toEqual({
			previous: false,
			next: true
		});
		expect(stepsEnabled({ ...open, nextRefused: true })).toEqual({ previous: true, next: false });
	});

	it('takes a step only on an episodic entry, with somewhere to go or the steps not in, no switch on its way, and its episode not refused', () => {
		fc.assert(
			fc.property(facts, (f) => {
				const steps = stepsEnabled(f);
				expect(steps.previous).toBe(
					f.episodic && (f.previousOpen || f.unanswered) && !f.switching && !f.previousRefused
				);
				expect(steps.next).toBe(
					f.episodic && (f.nextOpen || f.unanswered) && !f.switching && !f.nextRefused
				);
			})
		);
	});
});

const playable: EpisodeStanding = { listed: true, unaired: false, beyondPlayable: false };

const standings = fc.record({
	listed: fc.constantFrom(true, false, null),
	unaired: fc.boolean(),
	beyondPlayable: fc.boolean()
});

describe('switchRefuses', () => {
	it('takes an episode that is listed, aired and within the count', () => {
		expect(switchRefuses(false, playable)).toBe(false);
	});

	it('takes an episode whose listing is not known yet', () => {
		expect(switchRefuses(false, { ...playable, listed: null })).toBe(false);
	});

	it('refuses every episode while what has aired is being read', () => {
		fc.assert(
			fc.property(standings, (s) => {
				expect(switchRefuses(true, s)).toBe(true);
			})
		);
	});

	it('refuses an episode no play can reach', () => {
		expect(switchRefuses(false, { ...playable, listed: false })).toBe(true);
		expect(switchRefuses(false, { ...playable, unaired: true })).toBe(true);
		expect(switchRefuses(false, { ...playable, beyondPlayable: true })).toBe(true);
	});

	it('refuses, with the video sources on, no episode only past the count: the switch checks it again', () => {
		expect(switchRefuses(false, { ...playable, beyondPlayable: true }, true)).toBe(false);
		expect(switchRefuses(false, { ...playable, listed: false, beyondPlayable: true }, true)).toBe(
			true
		);
		expect(switchRefuses(false, { ...playable, unaired: true }, true)).toBe(true);
		expect(switchRefuses(true, playable, true)).toBe(true);
	});

	it('refuses an episode not known yet only while what has aired is read', () => {
		expect(switchRefuses(false, null)).toBe(false);
		expect(switchRefuses(true, null)).toBe(true);
		expect(switchRefuses(false, null, true)).toBe(false);
	});

	it('refuses, with the video sources on, the dead ends but one past the count alone', () => {
		fc.assert(
			fc.property(standings, (s) => {
				expect(switchRefuses(false, s, true)).toBe(s.listed === false || s.unaired);
			})
		);
	});

	it('refuses, with the schedule read, exactly the dead ends', () => {
		fc.assert(
			fc.property(standings, (s) => {
				expect(switchRefuses(false, s)).toBe(s.listed === false || s.unaired || s.beyondPlayable);
			})
		);
	});
});

describe('switchGate', () => {
	const standing = (over: Partial<EpisodeStanding> = {}): EpisodeStanding => ({
		listed: true,
		unaired: false,
		beyondPlayable: false,
		...over
	});

	it('plays an episode nothing keeps a play from', () => {
		expect(switchGate(false, standing(), true)).toBe('switch');
		expect(switchGate(false, standing({ listed: null }), false)).toBe('switch');
	});

	it('checks an episode past the playable count again with the video sources on', () => {
		expect(switchGate(false, standing({ beyondPlayable: true }), true)).toBe('recheck');
	});

	it('refuses it without them, and refuses anything while what has aired is read', () => {
		expect(switchGate(false, standing({ beyondPlayable: true }), false)).toBe('refused');
		expect(switchGate(true, standing(), true)).toBe('refused');
		expect(switchGate(false, standing({ unaired: true }), true)).toBe('refused');
		expect(switchGate(false, standing({ listed: false }), true)).toBe('refused');
	});

	it('refuses what the switch refuses, and checks again only past the count (property)', () => {
		const standings = fc.record({
			listed: fc.option(fc.boolean(), { nil: null }),
			unaired: fc.boolean(),
			beyondPlayable: fc.boolean()
		});
		fc.assert(
			fc.property(fc.boolean(), standings, fc.boolean(), (pending, s, rechecks) => {
				const gate = switchGate(pending, s, rechecks);
				expect(gate === 'refused').toBe(switchRefuses(pending, s, rechecks));
				// Checked again only past the count, listed or not known to
				// be unlisted, aired, the airing read, with the sources on.
				expect(gate === 'recheck').toBe(
					rechecks && !pending && s.listed !== false && !s.unaired && s.beyondPlayable
				);
				expect(gate === 'switch').toBe(!pending && deadEnd(s) === null);
			})
		);
	});
});
