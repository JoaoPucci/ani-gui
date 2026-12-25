import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { answeredFor, drawnFor, lapse, LAPSED, sameAnswer, type Answer } from './steps-lapsed';
import { askedBy } from './steps-kept';
import { fakeSteps } from '../../test/steps-fake';

const drawn = (key: string): Answer => ({
	key,
	seq: 1,
	steps: { a: fakeSteps([{ cap: 12, last_watched: 5 }])[0] },
	asked: askedBy([['a', { cap: 12, last_watched: 5 }]])
});

describe('a lapsed answer', () => {
	it('is held under no place, with what it answered', () => {
		const a = drawn('A');
		const lapsed = lapse(a);
		expect(lapsed.key).toBe(LAPSED);
		expect(lapsed.steps).toBe(a.steps);
		expect(lapsed.asked).toBe(a.asked);
		expect(lapsed.seq).toBe(a.seq);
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

	it("is a viewer's steps for the question they answer, and none for another or once it lapsed", () => {
		const a = answer();
		expect(answeredFor(a, 'a', JSON.stringify(ask))?.resume.episode).toBe(6);
		expect(answeredFor(lapse(a), 'a', JSON.stringify(ask))).toBeUndefined();
		expect(answeredFor(a, 'a', JSON.stringify({ ...ask, cap: 10 }))).toBeUndefined();
		expect(answeredFor(a, 'b', JSON.stringify(ask))).toBeUndefined();
		expect(answeredFor(null, 'a', JSON.stringify(ask))).toBeUndefined();
		// An answer that asked a viewer nothing answers it nothing.
		expect(answeredFor({ ...a, asked: {} }, 'a', JSON.stringify(ask))).toBeUndefined();
	});

	it('answers nothing from a lapsed answer, whatever the viewer or question', () => {
		const viewer = fc.constantFrom('a', 'b');
		const question = fc.constantFrom(ask, { ...ask, cap: 10 }).map((q) => JSON.stringify(q));
		fc.assert(
			fc.property(fc.boolean(), viewer, question, (lapsed, id, key) => {
				const a = answer();
				const got = answeredFor(lapsed ? lapse(a) : a, id, key);
				expect(got).toBe(lapsed ? undefined : answeredFor(a, id, key));
			})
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

describe('sameAnswer', () => {
	/** An answer for the place `key`, numbered `seq`, to the viewer
	 *  `id` whose history names `last`. */
	const answer = (key: string, seq: number, id: string, last: number): Answer => ({
		key,
		seq,
		steps: { [id]: fakeSteps([{ cap: 12, last_watched: last }])[0] },
		asked: askedBy([[id, { cap: 12, last_watched: last }]])
	});

	it('is nothing drawn alike to nothing', () => {
		expect(sameAnswer(null, answer('A', 1, 'a', 5))).toBe(false);
	});

	it('holds for answers read apart that answer alike, whatever their numbers', () => {
		fc.assert(
			fc.property(
				fc.constantFrom('A', 'B'),
				fc.integer({ min: 1, max: 20 }),
				fc.integer({ min: 1, max: 20 }),
				fc.constantFrom('a', 'b'),
				fc.integer({ min: 0, max: 12 }),
				(key, seq, other, id, last) => {
					expect(sameAnswer(answer(key, seq, id, last), answer(key, other, id, last))).toBe(true);
				}
			)
		);
	});

	it('fails for another place, viewer or step, and for a lapsed answer', () => {
		fc.assert(
			fc.property(
				fc.record({
					key: fc.constantFrom('A', 'B'),
					id: fc.constantFrom('a', 'b'),
					last: fc.integer({ min: 0, max: 12 })
				}),
				fc.record({
					key: fc.constantFrom('A', 'B'),
					id: fc.constantFrom('a', 'b'),
					last: fc.integer({ min: 0, max: 12 })
				}),
				(x, y) => {
					const alike = x.key === y.key && x.id === y.id && x.last === y.last;
					expect(sameAnswer(answer(x.key, 1, x.id, x.last), answer(y.key, 1, y.id, y.last))).toBe(
						alike
					);
				}
			)
		);
		const a = answer('A', 1, 'a', 5);
		expect(sameAnswer(lapse(a), a)).toBe(false);
	});
});
