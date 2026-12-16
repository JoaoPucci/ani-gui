import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { afterQuestion, drawnFor, lapse, lapsedFor, LAPSED, type Answer } from './steps-lapsed';
import { fakeSteps } from '../../test/steps-fake';

const drawn = (key: string): Answer => ({
	key,
	seq: 1,
	steps: { a: fakeSteps([{ cap: 12, last_watched: 5 }])[0] }
});

describe('a lapsed answer', () => {
	it('is held under no place, and answers the place it answered', () => {
		const lapsed = lapse(drawn('A'));
		expect(lapsed.key).toBe(LAPSED);
		expect(lapsedFor(lapsed, 'A')).toBe(lapsed);
		expect(lapsedFor(lapsed, 'B')).toBeUndefined();
	});

	it('is none while the answer drawn has not lapsed, or there is none', () => {
		expect(lapsedFor(drawn('A'), 'A')).toBeUndefined();
		expect(lapsedFor(null, 'A')).toBeUndefined();
	});

	it('stops answering its place once that place comes back unanswered, and only then', () => {
		const lapsed = lapse(drawn('A'));
		expect(afterQuestion(lapsed, 'A', true)).toBe(lapsed);
		expect(afterQuestion(lapsed, 'B', false)).toBe(lapsed);
		const failed = afterQuestion(lapsed, 'A', false);
		expect(lapsedFor(failed, 'A')).toBeUndefined();
		expect(failed?.steps).toBe(lapsed.steps);
		expect(afterQuestion(null, 'A', false)).toBeNull();
	});

	it('answers exactly its own place, whatever the keys', () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), fc.boolean(), (key, other, whole) => {
				const lapsed = lapse(drawn(key));
				expect(lapsedFor(lapsed, other) !== undefined).toBe(other === key);
				// Only its own place's failure gives it up.
				const after = afterQuestion(lapsed, other, whole);
				expect(lapsedFor(after, key) !== undefined).toBe(whole || other !== key);
			})
		);
	});
});

describe('drawnFor', () => {
	it('is the answer for the place held now, and nothing for another, a lapsed one or none', () => {
		const a = drawn('a');
		expect(drawnFor(a, 'a')).toBe(a);
		expect(drawnFor(a, 'b')).toBeUndefined();
		expect(drawnFor(lapse(a), 'a')).toBeUndefined();
		expect(drawnFor(null, 'a')).toBeUndefined();
	});

	it('is the answer exactly when its key is the place held now', () => {
		const key = fc.constantFrom('a', 'b', LAPSED);
		fc.assert(
			fc.property(key, key, (held, wanted) => {
				const a = drawn(held);
				expect(drawnFor(a, wanted)).toBe(held === wanted ? a : undefined);
			})
		);
	});
});
