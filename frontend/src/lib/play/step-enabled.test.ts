import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { stepsEnabled, switchRefuses, type StepFacts } from './step-enabled';
import type { EpisodeStanding } from './reload-offer';

const open: StepFacts = {
	episodic: true,
	previousOpen: true,
	nextOpen: true,
	switching: false,
	previousRefused: false,
	nextRefused: false
};

const facts = fc.record({
	episodic: fc.boolean(),
	previousOpen: fc.boolean(),
	nextOpen: fc.boolean(),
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

	it('takes a step only on an episodic entry, with somewhere to go, no switch on its way, and its episode not refused', () => {
		fc.assert(
			fc.property(facts, (f) => {
				const steps = stepsEnabled(f);
				expect(steps.previous).toBe(
					f.episodic && f.previousOpen && !f.switching && !f.previousRefused
				);
				expect(steps.next).toBe(f.episodic && f.nextOpen && !f.switching && !f.nextRefused);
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

	it('refuses, with the schedule read, exactly the dead ends', () => {
		fc.assert(
			fc.property(standings, (s) => {
				expect(switchRefuses(false, s)).toBe(s.listed === false || s.unaired || s.beyondPlayable);
			})
		);
	});
});
