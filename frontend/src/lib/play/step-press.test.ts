// Whether the answer to where the player's steps go is out. Whether a
// press is taken is the step rule's ($lib/play/step-enabled.test.ts).
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { stepsWaiting } from './step-press';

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
