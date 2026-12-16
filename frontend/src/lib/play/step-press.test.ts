// Whether the player's Previous or Next takes a press: the button's
// rule, which its key follows too.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { stepTakesPress } from './step-press';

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
