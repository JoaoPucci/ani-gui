// What an answer of the steps route is: the shape every page reads off
// it, as the backend answers (offer/steps.rs, offer/resume.rs).

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { isAnswer } from './steps-shape';

describe('isAnswer', () => {
	const step = (episode: unknown) => ({ episode, open: true });

	it('takes what the backend answers, around the episode playing or not', () => {
		expect(isAnswer({ resume: { episode: 6 } })).toBe(true);
		// At the first episode the step back names episode 0, shut.
		expect(
			isAnswer({
				resume: { episode: 1 },
				around: { previous: { episode: 0, open: false }, next: { episode: 2, open: true } }
			})
		).toBe(true);
		// Never sent (an answer with no steps around leaves `around` out),
		// and read as none if it were.
		expect(isAnswer({ resume: { episode: 6 }, around: null })).toBe(true);
		expect(
			isAnswer({ resume: { episode: 6.5 }, around: { previous: step(5), next: step(7) } })
		).toBe(true);
	});

	it('takes nothing that names no episode to go on to, nor steps it cannot name', () => {
		for (const one of [
			{ resume: {} },
			{ resume: { episode: '6' } },
			{ resume: { episode: null } },
			{ resume: { episode: 6 }, around: 5 },
			{ resume: { episode: 6 }, around: {} },
			{ resume: { episode: 6 }, around: { previous: null, next: step(7) } },
			{ resume: { episode: 6 }, around: { previous: step(5), next: step('7') } }
		])
			expect(isAnswer(one)).toBe(false);
	});

	it('takes only what a page can read where Continue goes, and the steps around, off', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.jsonValue(),
					fc.record({ resume: fc.jsonValue(), around: fc.jsonValue() }),
					fc.record({
						resume: fc.record({ episode: fc.oneof(fc.double(), fc.jsonValue()) }),
						around: fc.oneof(
							fc.constant(null),
							fc.record({
								previous: fc.record({ episode: fc.oneof(fc.double(), fc.jsonValue()) }),
								next: fc.oneof(fc.jsonValue(), fc.record({ episode: fc.double() }))
							})
						)
					})
				),
				(one) => {
					if (!isAnswer(one)) return;
					expect(typeof one.resume.episode).toBe('number');
					if (one.around == null) return;
					expect(typeof one.around.previous.episode).toBe('number');
					expect(typeof one.around.next.episode).toBe('number');
				}
			)
		);
	});
});
