import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	afterQuestion,
	answeredFor,
	drawnFor,
	lapse,
	lapsedFor,
	lapsedStepsFor,
	LAPSED,
	type Answer
} from './steps-lapsed';
import { askedBy } from './steps-kept';
import { fakeSteps } from '../../test/steps-fake';

const drawn = (key: string): Answer => ({
	key,
	seq: 1,
	steps: { a: fakeSteps([{ cap: 12, last_watched: 5 }])[0] },
	asked: askedBy([['a', { cap: 12, last_watched: 5 }]])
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

describe('answeredFor', () => {
	const ask = { cap: 12, last_watched: 5 };
	const answer = (): Answer => ({
		key: 'A',
		seq: 1,
		steps: { a: fakeSteps([ask])[0] },
		asked: askedBy([['a', ask]])
	});

	it("is a viewer's steps for the question they answer, lapsed or not, and none for another", () => {
		const a = answer();
		expect(answeredFor(a, 'a', JSON.stringify(ask))?.resume.episode).toBe(6);
		expect(answeredFor(lapse(a), 'a', JSON.stringify(ask))?.resume.episode).toBe(6);
		expect(answeredFor(a, 'a', JSON.stringify({ ...ask, cap: 10 }))).toBeUndefined();
		expect(answeredFor(a, 'b', JSON.stringify(ask))).toBeUndefined();
		expect(answeredFor(null, 'a', JSON.stringify(ask))).toBeUndefined();
		// An answer that asked a viewer nothing answers it nothing.
		expect(answeredFor({ ...a, asked: {} }, 'a', JSON.stringify(ask))).toBeUndefined();
	});

	it('answers, with `lapsed` false, as it does but never from a lapsed answer', () => {
		const viewer = fc.constantFrom('a', 'b');
		const question = fc.constantFrom(ask, { ...ask, cap: 10 }).map((q) => JSON.stringify(q));
		const state = fc.constantFrom<(a: Answer) => Answer | null>(
			() => null,
			(a) => a,
			(a) => lapse(a),
			(a) => afterQuestion(lapse(a), 'A', false, { a: JSON.stringify(ask) })
		);
		fc.assert(
			fc.property(state, viewer, question, (make, id, key) => {
				const a = make(answer());
				const fresh = answeredFor(a, id, key, false);
				expect(fresh).toBe(a?.key === LAPSED ? undefined : answeredFor(a, id, key));
			})
		);
	});

	it('answers nothing once it lapsed and its question came back unanswered', () => {
		const lapsed = lapse(answer());
		const key = JSON.stringify(ask);
		expect(answeredFor(afterQuestion(lapsed, 'A', false), 'a', key)).toBeUndefined();
		// A failure for another place leaves it answering.
		expect(answeredFor(afterQuestion(lapsed, 'B', false), 'a', key)?.resume.episode).toBe(6);
		expect(answeredFor(afterQuestion(lapsed, 'A', true), 'a', key)?.resume.episode).toBe(6);
		fc.assert(
			fc.property(fc.constantFrom('A', 'B'), fc.boolean(), (asked, whole) => {
				const got = answeredFor(afterQuestion(lapsed, asked, whole), 'a', key);
				expect(got !== undefined).toBe(whole || asked !== 'A');
			})
		);
	});

	it('answers no viewer whose same question came back unanswered in any place, once it lapsed', () => {
		const two: Answer = {
			key: 'A',
			seq: 1,
			steps: { a: fakeSteps([ask])[0], b: fakeSteps([{ ...ask, last_watched: 3 }])[0] },
			asked: askedBy([
				['a', ask],
				['b', { ...ask, last_watched: 3 }]
			])
		};
		// Place B asked a the same question and b another, and failed.
		const failed = askedBy([
			['a', ask],
			['b', { ...ask, last_watched: 4 }]
		]);
		const after = afterQuestion(lapse(two), 'B', false, failed);
		expect(answeredFor(after, 'a', JSON.stringify(ask))).toBeUndefined();
		expect(after?.lapsedFrom).toBe('A');
		// Answered, or not lapsed: left as it is.
		expect(afterQuestion(lapse(two), 'B', true, failed)?.asked).toEqual(two.asked);
		expect(afterQuestion(two, 'B', false, failed)).toBe(two);
		// Nothing to take from it: the same answer, not a copy.
		const lapsed = lapse(two);
		const other = askedBy([['a', { ...ask, last_watched: 9 }]]);
		expect(afterQuestion(lapsed, 'B', false, other)).toBe(lapsed);
		expect(afterQuestion(lapsed, 'B', true, failed)).toBe(lapsed);
		// Back at its place, it gives b its steps and a none.
		expect(lapsedStepsFor(after, 'A', 'b')).toBe(two.steps.b);
		expect(lapsedStepsFor(after, 'A', 'a')).toBeUndefined();
		expect(lapsedStepsFor(after, 'B', 'b')).toBeUndefined();
		expect(lapsedStepsFor(two, 'A', 'b')).toBeUndefined();
	});

	it('keeps answering a viewer after a failure exactly when that viewer was not asked the same question', () => {
		const question = fc.record({
			cap: fc.constantFrom(10, 12),
			last_watched: fc.integer({ min: 1, max: 3 })
		});
		fc.assert(
			fc.property(
				question,
				question,
				fc.boolean(),
				fc.constantFrom('A', 'B'),
				(was, failed, whole, place) => {
					const a: Answer = lapse({
						key: 'A',
						seq: 1,
						steps: { a: fakeSteps([was])[0] },
						asked: askedBy([['a', was]])
					});
					const after = afterQuestion(a, place, whole, askedBy([['a', failed]]));
					const key = JSON.stringify(was);
					const same = JSON.stringify(was) === JSON.stringify(failed);
					const answers = whole || (place !== 'A' && !same);
					expect(answeredFor(after, 'a', key) !== undefined).toBe(answers);
				}
			)
		);
	});

	it('gives a viewer, back at its place, what draw gives it for its question', () => {
		const question = fc.record({
			cap: fc.constantFrom(10, 12),
			last_watched: fc.integer({ min: 1, max: 3 })
		});
		fc.assert(
			fc.property(
				question,
				question,
				fc.boolean(),
				fc.constantFrom('A', 'B'),
				fc.constantFrom('a', 'b'),
				(was, failed, whole, place, id) => {
					const lapsed = lapse({
						key: 'A',
						seq: 1,
						steps: { a: fakeSteps([was])[0] },
						asked: askedBy([['a', was]])
					});
					const after = afterQuestion(lapsed, place, whole, askedBy([['a', failed]]));
					expect(lapsedStepsFor(after, 'A', id)).toBe(answeredFor(after, id, JSON.stringify(was)));
				}
			)
		);
	});

	it('answers exactly the question it was asked, for each viewer', () => {
		const question = fc.record({
			cap: fc.option(fc.integer({ min: 1, max: 30 }), { nil: null }),
			last_watched: fc.option(fc.integer({ min: 1, max: 30 }), { nil: null })
		});
		fc.assert(
			fc.property(question, question, fc.constantFrom('a', 'b'), (asked, now, id) => {
				const a: Answer = {
					key: 'K',
					seq: 1,
					steps: { a: fakeSteps([asked])[0] },
					asked: askedBy([['a', asked]])
				};
				const got = answeredFor(a, id, JSON.stringify(now));
				const same = id === 'a' && JSON.stringify(asked) === JSON.stringify(now);
				expect(got).toBe(same ? a.steps.a : undefined);
			})
		);
	});
});
