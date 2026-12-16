import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { stepsEnabled, type StepFacts } from './step-enabled';

const open = {
	previousOpen: true,
	nextOpen: true,
	switching: false,
	airingPending: false,
	delisted: false
} as StepFacts;

const facts = fc.record({
	previousOpen: fc.boolean(),
	nextOpen: fc.boolean(),
	switching: fc.boolean(),
	airingPending: fc.boolean(),
	delisted: fc.boolean()
});

describe('stepsEnabled', () => {
	it('takes both steps with somewhere to go and nothing on its way', () => {
		expect(stepsEnabled(open)).toEqual({ previous: true, next: true });
	});

	it('takes no step with nowhere to go', () => {
		expect(stepsEnabled({ ...open, previousOpen: false, nextOpen: false })).toEqual({
			previous: false,
			next: false
		});
	});

	it('holds both steps while a switch is on its way', () => {
		expect(stepsEnabled({ ...open, switching: true })).toEqual({ previous: false, next: false });
	});

	it('holds Next, and only Next, while what has aired is being read', () => {
		expect(stepsEnabled({ ...open, airingPending: true })).toEqual({
			previous: true,
			next: false
		});
	});

	it('takes neither step on a show the provider no longer lists', () => {
		// The switch refuses every episode of it, as the episode tiles show.
		expect(stepsEnabled({ ...open, delisted: true } as StepFacts)).toEqual({
			previous: false,
			next: false
		});
	});

	it('takes a step only with somewhere to go, no switch on its way, and the show listed', () => {
		fc.assert(
			fc.property(facts, (f) => {
				const steps = stepsEnabled(f);
				expect(steps.previous).toBe(f.previousOpen && !f.switching && !f.delisted);
				if (steps.next) {
					expect(f.nextOpen).toBe(true);
					expect(f.switching).toBe(false);
					expect(f.delisted).toBe(false);
				}
			})
		);
	});

	it('reads what has aired for Next alone', () => {
		fc.assert(
			fc.property(facts, (f) => {
				const read = stepsEnabled({ ...f, airingPending: false });
				const reading = stepsEnabled({ ...f, airingPending: true });
				expect(reading.previous).toBe(read.previous);
				expect(reading.next).toBe(false);
			})
		);
	});
});
