// The answers a steps reader gave, kept by ask for every book it
// serves, and the one question a book asks of it.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { Steps, StepsAsk } from './steps';
import {
	askAll,
	byViewer,
	factsRevision,
	isAnswer,
	keepAll,
	keptBy,
	keptFor,
	recall,
	sourcesAsked,
	type Asks
} from './steps-kept';
import { factsSeen } from './steps-facts';
import { fakeSteps } from '../../test/steps-fake';

const watched = (last: number): StepsAsk => ({ cap: 12, last_watched: last });
const asks = (...lasts: number[]): Asks => lasts.map((last, i) => [`v${i}`, watched(last)]);

describe('keptBy', () => {
	it('keeps one set of answers per reader, for every book it serves', () => {
		const reader = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const other = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		expect(keptBy(reader)).toBe(keptBy(reader));
		expect(keptBy(other)).not.toBe(keptBy(reader));
	});
});

describe('keepAll / recall', () => {
	it('recalls the answers kept for every ask, by viewer', () => {
		const kept = new Map<string, Steps>();
		const held = asks(5, 7);
		keepAll(kept, held, fakeSteps(held.map(([, ask]) => ask)));
		const known = recall(kept, [
			['b', watched(7)],
			['a', watched(5)]
		]);
		expect(known?.a.resume.episode).toBe(6);
		expect(known?.b.resume.episode).toBe(8);
	});

	it('recalls nothing when any ask was not answered before', () => {
		const kept = new Map<string, Steps>();
		const held = asks(5);
		keepAll(kept, held, fakeSteps([watched(5)]));
		expect(recall(kept, asks(5, 9))).toBeUndefined();
	});

	it('keeps the latest five hundred asks, the oldest leaving first', () => {
		fc.assert(
			fc.property(fc.array(fc.integer({ min: 1, max: 700 }), { maxLength: 900 }), (lasts) => {
				const kept = new Map<string, Steps>();
				for (const last of lasts) keepAll(kept, asks(last), fakeSteps([watched(last)]));
				const distinct = [...new Set([...lasts].reverse())];
				expect(kept.size).toBe(Math.min(distinct.length, 500));
				// The latest asked are the ones kept.
				for (const last of distinct.slice(0, 500)) {
					expect(recall(kept, asks(last))?.v0).toEqual(fakeSteps([watched(last)])[0]);
				}
			}),
			{ numRuns: 30 }
		);
	});
});

describe('byViewer', () => {
	it('names each answer by the viewer it was asked for', () => {
		const steps = fakeSteps([watched(1), watched(2)]);
		expect(byViewer(asks(1, 2), steps)).toEqual({ v0: steps[0], v1: steps[1] });
	});
});

describe('askAll', () => {
	it('answers one answer per ask, in order', async () => {
		const reader = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const got = await askAll(reader, asks(3, 4));
		expect(reader).toHaveBeenCalledWith([watched(3), watched(4)]);
		expect(got?.map((s) => s.resume.episode)).toEqual([4, 5]);
	});

	it('answers nothing when the reader fails or answers some other number', async () => {
		expect(await askAll(async () => Promise.reject(new Error('down')), asks(3))).toBeNull();
		expect(await askAll(async () => [], asks(3))).toBeNull();
		expect(await askAll(async () => null as unknown as Steps[], asks(3))).toBeNull();
		expect(await askAll(async () => undefined as unknown as Steps[], asks(3))).toBeNull();
		expect(await askAll(async () => 'x' as unknown as Steps[], asks(3))).toBeNull();
	});

	it('answers nothing for a list holding something that is no answer', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 4 }),
				fc.nat(),
				fc.constantFrom<unknown>(
					null,
					undefined,
					0,
					7,
					'',
					'x',
					true,
					{},
					{ resume: null },
					{ resume: 6 }
				),
				async (n, at, odd) => {
					const lasts = Array.from({ length: n }, (_, i) => i + 1);
					const reader = async (a: StepsAsk[]) => {
						const answers: unknown[] = fakeSteps(a);
						answers[at % n] = odd;
						return answers as Steps[];
					};
					expect(await askAll(reader, asks(...lasts))).toBeNull();
				}
			)
		);
	});
});

describe('askAll, over any list a response can carry', () => {
	it('answers it only when each of its entries names where Continue goes', async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(fc.jsonValue(), { minLength: 1, maxLength: 4 }), async (list) => {
				const lasts = list.map((_, i) => i + 1);
				const got = await askAll(async () => list as unknown as Steps[], asks(...lasts));
				const answers = list.every(isAnswer);
				expect(got).toBe(answers ? list : null);
			})
		);
	});
});

describe('isAnswer', () => {
	const step = (episode: unknown) => ({ episode, open: true });

	it('takes what the backend answers, around the episode playing or not', () => {
		expect(isAnswer({ resume: { episode: 6 } })).toBe(true);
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

describe('keepAll, given an answer that throws as it is read', () => {
	it('keeps nothing for it', () => {
		const kept = new Map<string, Steps>();
		const unreadable = {
			resume: { episode: 6 },
			get recheck_in(): never {
				throw new Error('unreadable');
			}
		} as unknown as Steps;
		expect(() => keepAll(kept, asks(5), [unreadable])).toThrow('unreadable');
		expect(keptFor(kept, watched(5))).toBeUndefined();
	});
});

describe('askAll and keepAll, with nothing to ask or nothing answered', () => {
	it('answers nobody asked about asking nobody', async () => {
		const reader = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		expect(await askAll(reader, [])).toEqual([]);
		expect(reader).not.toHaveBeenCalled();
	});

	it('keeps nothing of a failed answer', () => {
		const kept = new Map<string, Steps>();
		keepAll(kept, [['a', { cap: 12, last_watched: 3 }]], null);
		expect(kept.size).toBe(0);
	});
});

describe('an answer that says when to ask again', () => {
	const lapsing = (held: Asks): Steps[] =>
		fakeSteps(held.map(([, ask]) => ask)).map((steps) => ({ ...steps, recheck_in: 60 }));

	it('is recalled until then, and not after', () => {
		const kept = new Map<string, Steps>();
		const held = asks(5);
		keepAll(kept, held, lapsing(held), 1_000);
		expect(recall(kept, held, 60_999)?.v0.resume.episode).toBe(6);
		expect(keptFor(kept, watched(5), 60_999)).toBeDefined();
		expect(recall(kept, held, 61_000)).toBeUndefined();
		expect(keptFor(kept, watched(5), 61_000)).toBeUndefined();
	});

	it('leaves an answer that does not say kept for as long as it is asked', () => {
		const kept = new Map<string, Steps>();
		const held = asks(5);
		keepAll(kept, held, fakeSteps([watched(5)]), 0);
		expect(recall(kept, held, 10 * 24 * 3600 * 1000)?.v0.resume.episode).toBe(6);
	});
});

describe('sourcesAsked', () => {
	const on = { aniGui: { flags: { video_sources: true } } };
	const off = { aniGui: { flags: {} } };

	it('with the switch on, drops every answer kept before it, since what the sources keep may have changed', () => {
		const kept = new Map<string, Steps>();
		keepAll(kept, asks(5), fakeSteps([watched(5)]));
		sourcesAsked(on);
		expect(keptFor(kept, watched(5))).toBeUndefined();
		expect(kept.size).toBe(0);
		// An answer kept after it is held as any other.
		keepAll(kept, asks(5), fakeSteps([watched(5)]));
		expect(keptFor(kept, watched(5))?.resume.episode).toBe(6);
	});

	it('with the switch off, keeps them: nothing the steps read changes', () => {
		const kept = new Map<string, Steps>();
		keepAll(kept, asks(5), fakeSteps([watched(5)]));
		sourcesAsked(off);
		sourcesAsked(undefined);
		expect(keptFor(kept, watched(5))?.resume.episode).toBe(6);
	});

	it('keeps no answer to a question asked before it, landing after', () => {
		const kept = new Map<string, Steps>();
		const asked = factsRevision();
		sourcesAsked(on);
		keepAll(kept, asks(5), fakeSteps([watched(5)]), Date.now(), asked);
		expect(keptFor(kept, watched(5))).toBeUndefined();
		const now = factsRevision();
		keepAll(kept, asks(5), fakeSteps([watched(5)]), Date.now(), now);
		expect(keptFor(kept, watched(5))?.resume.episode).toBe(6);
	});
});

describe('factsSeen', () => {
	it('drops every answer kept once the backend says what the steps read of the sources changed', () => {
		const kept = new Map<string, Steps>();
		factsSeen('7');
		keepAll(kept, asks(5), fakeSteps([watched(5)]));
		// The same count, or none said, is no change.
		factsSeen('7');
		factsSeen(null);
		factsSeen(undefined);
		expect(keptFor(kept, watched(5))?.resume.episode).toBe(6);
		factsSeen('8');
		expect(keptFor(kept, watched(5))).toBeUndefined();
	});

	it('reads a lower count, a backend started again, as a change too', () => {
		const kept = new Map<string, Steps>();
		factsSeen('9');
		keepAll(kept, asks(5), fakeSteps([watched(5)]));
		factsSeen('0');
		expect(keptFor(kept, watched(5))).toBeUndefined();
	});
});
