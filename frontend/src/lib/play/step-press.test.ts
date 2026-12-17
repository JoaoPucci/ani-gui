// Whether the player's Previous or Next takes a press: the button's
// rule, which its key follows too.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { stepTakesPress, stepsWaiting } from './step-press';

describe('stepTakesPress', () => {
	it('takes a press with somewhere open to go', () => {
		expect(stepTakesPress(true, false, false)).toBe(true);
	});

	it('takes a press that asks again when the steps could not be asked', () => {
		expect(stepTakesPress(false, true, false)).toBe(true);
	});

	it('takes no press to ask again while the button is held back', () => {
		expect(stepTakesPress(false, true, true)).toBe(false);
	});

	it('takes no press with nowhere to go and an answer in', () => {
		expect(stepTakesPress(false, false, false)).toBe(false);
	});

	it('asks again only when the button would take the press', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (open, unanswered, held) => {
				const buttonEnabled = (open || unanswered) && !held;
				if (!open) expect(stepTakesPress(open, unanswered, held)).toBe(buttonEnabled);
				else expect(stepTakesPress(open, unanswered, held)).toBe(true);
			})
		);
	});
});

describe('stepsWaiting', () => {
	it('is while the question asked has no answer drawn and has not failed', () => {
		expect(stepsWaiting(true, false, false)).toBe(true);
	});

	it('is not before the question is asked, once it failed, or once it is answered', () => {
		expect(stepsWaiting(false, false, false)).toBe(false);
		expect(stepsWaiting(true, true, false)).toBe(false);
		expect(stepsWaiting(true, false, true)).toBe(false);
	});

	it('is exactly an asked question with neither an answer nor a failure', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (asked, unanswered, drawn) => {
				expect(stepsWaiting(asked, unanswered, drawn)).toBe(asked && !unanswered && !drawn);
			})
		);
	});
});
