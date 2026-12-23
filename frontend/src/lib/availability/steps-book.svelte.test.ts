// Where each viewer a page shows goes, as the backend answers it: the
// page draws only the answer to the question it holds now, and an
// action waits for that answer, asking again after a failed one. The rules
// themselves are the backend's (offer/steps.rs, its own tests).

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Steps, StepsAsk } from './steps';
import { StepsBook as Book } from './steps-book.svelte';
import { sourcesAsked } from './steps-kept';
import { factsSeen } from './steps-facts';
import { fakeSteps } from '../../test/steps-fake';

/** Every book a case opens, ended as the case ends, as a page ends its
 *  own as it goes: a book left open goes on hearing each change a later
 *  case says of what the sources keep, and asks its own case's asker
 *  again for it. */
const opened: Book[] = [];
class StepsBook extends Book {
	constructor(...args: ConstructorParameters<typeof Book>) {
		super(...args);
		opened.push(this);
	}
}
afterEach(() => {
	for (const book of opened.splice(0)) book.end();
});

/** An ask the test answers by hand, in any order. */
function gated() {
	const asks: { asks: StepsAsk[]; answer: (ok: boolean) => void }[] = [];
	const ask = vi.fn(
		(a: StepsAsk[]) =>
			new Promise<Steps[]>((resolve, reject) => {
				asks.push({
					asks: a,
					answer: (ok) => (ok ? resolve(fakeSteps(a)) : reject(new Error('down')))
				});
			})
	);
	return { ask, asks };
}

const watched = (last: number): StepsAsk => ({ cap: 12, last_watched: last });

/** An answer, naming where Continue goes, that throws as it is read. */
function unreadable(): object {
	return {
		resume: { episode: 6 },
		get recheck_in(): never {
			throw new Error('unreadable');
		}
	};
}

describe('StepsBook', () => {
	it('draws nothing for a viewer until the backend answers, then its answer', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		expect(book.of('a')).toBeUndefined();
		expect(asks[0].asks).toEqual([watched(5)]);
		asks[0].answer(true);
		await book.settled();
		expect(book.of('a')?.resume.episode).toBe(6);
		expect(book.now('a')?.resume.episode).toBe(6);
	});

	it('asks once for what did not change', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(true);
		await book.settled();
		book.update({ a: watched(5) });
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('holds the last answer while one for a changed place is out, draws nothing from it there, and acts only on the new one', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(true);
		await book.settled();
		book.update({ a: watched(6) });
		expect(book.of('a')?.resume.episode).toBe(6);
		expect(book.now('a')).toBeUndefined();
		expect(book.drawAnswered('a', watched(6))).toBeUndefined();
		// It still answers the question it was asked.
		expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
		const acted = book.when('a');
		asks[1].answer(true);
		expect((await acted)?.resume.episode).toBe(7);
		expect(book.of('a')?.resume.episode).toBe(7);
	});

	it('asks once for places that changed while an answer was out, with the latest', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		book.update({ a: watched(6) });
		book.update({ a: watched(7) });
		expect(ask).toHaveBeenCalledTimes(1);
		asks[0].answer(true);
		await vi.waitFor(() => expect(ask).toHaveBeenCalledTimes(2));
		expect(asks[1].asks).toEqual([watched(7)]);
		asks[1].answer(true);
		await book.settled();
		expect(book.now('a')?.resume.episode).toBe(8);
	});

	it('answers each of several viewers by its own key', async () => {
		const book = new StepsBook((a) => Promise.resolve(fakeSteps(a)));
		book.update({ a: watched(5), b: { cap: 3, last_watched: 3 }, c: {} });
		await book.settled();
		expect(book.now('a')?.resume.episode).toBe(6);
		expect(book.now('b')?.resume.episode).toBe(3);
		expect(book.now('c')?.resume.episode).toBe(1);
		expect(book.now('d')).toBeUndefined();
	});

	it('asks nothing for a page that holds nobody', async () => {
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve(fakeSteps(a)));
		const book = new StepsBook(ask);
		book.update({});
		await book.settled();
		expect(ask).not.toHaveBeenCalled();
		expect(book.now('a')).toBeUndefined();
	});

	it('leaves the last answer drawn when an ask fails, and asks again when an action waits', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(true);
		await book.settled();
		book.update({ a: watched(6) });
		asks[1].answer(false);
		await book.settled();
		expect(book.of('a')?.resume.episode).toBe(6);
		expect(book.now('a')).toBeUndefined();
		const acted = book.when('a');
		expect(ask).toHaveBeenCalledTimes(3);
		asks[2].answer(true);
		expect((await acted)?.resume.episode).toBe(7);
	});

	it('acts on nothing when the ask an action waited for fails again', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(false);
		await book.settled();
		const acted = book.when('a');
		asks[1].answer(false);
		expect(await acted).toBeUndefined();
	});

	it('takes an answer that does not answer every ask as a failed one', async () => {
		const book = new StepsBook(() => Promise.resolve([]));
		book.update({ a: watched(5) });
		expect(await book.when('a')).toBeUndefined();
	});

	it('answers at once what the same reader answered before, in any book', async () => {
		// An answer that does not say when to ask again is kept for the
		// reader, so a page come back to draws in its final look at once.
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve(fakeSteps(a)));
		const first = new StepsBook(ask);
		first.update({ a: watched(5), b: watched(12) });
		await first.settled();
		const again = new StepsBook(ask);
		again.update({ x: watched(12), y: watched(5) });
		expect(again.now('x')?.resume.episode).toBe(12);
		expect(again.now('y')?.resume.episode).toBe(6);
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('asks again, with the switch on, what it answered before a play asked the sources', async () => {
		// A play may teach the backend a file holding two episodes,
		// which moves the step back: an answer from before it is stale.
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve(fakeSteps(a)));
		const first = new StepsBook(ask);
		first.update({ a: watched(5) });
		await first.settled();
		sourcesAsked({ aniGui: { flags: { video_sources: true } } });
		const again = new StepsBook(ask);
		again.update({ a: watched(5) });
		await again.settled();
		expect(again.now('a')?.resume.episode).toBe(6);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('keeps no answer to a question out while a play asked the sources', async () => {
		const { ask, asks } = gated();
		const first = new StepsBook(ask);
		first.update({ a: watched(5) });
		sourcesAsked({ aniGui: { flags: { video_sources: true } } });
		asks[0].answer(true);
		await first.settled();
		// Drawn, since it is the answer there is, but not kept.
		expect(first.now('a')?.resume.episode).toBe(6);
		const again = new StepsBook(ask);
		again.update({ a: watched(5) });
		expect(again.now('a')).toBeUndefined();
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('settles an action on an answer another book took after its own ask failed', async () => {
		// The failed book finds the answer kept as it asks again, in the
		// same turn: the wait it starts must still settle.
		const { ask, asks } = gated();
		const failed = new StepsBook(ask);
		failed.update({ a: watched(9) });
		asks[0].answer(false);
		await failed.settled();
		expect(failed.now('a')).toBeUndefined();
		const other = new StepsBook(ask);
		other.update({ a: watched(9) });
		asks[1].answer(true);
		await other.settled();
		const hung = Symbol('hung');
		const acted = await Promise.race([
			failed.when('a'),
			new Promise((r) => setTimeout(() => r(hung), 200))
		]);
		expect(acted).not.toBe(hung);
		expect((acted as Steps | undefined)?.resume.episode).toBe(10);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('asks for a page holding anything not answered before', async () => {
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve(fakeSteps(a)));
		const first = new StepsBook(ask);
		first.update({ a: watched(5) });
		await first.settled();
		const again = new StepsBook(ask);
		again.update({ a: watched(5), b: watched(6) });
		expect(again.now('a')).toBeUndefined();
		await again.settled();
		expect(again.now('b')?.resume.episode).toBe(7);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it("takes no answer from another reader's", async () => {
		const first = new StepsBook((a) => Promise.resolve(fakeSteps(a)));
		first.update({ a: watched(5) });
		await first.settled();
		const { ask } = gated();
		const other = new StepsBook(ask);
		other.update({ a: watched(5) });
		expect(other.now('a')).toBeUndefined();
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('keeps an answer taken at once when an older question answers after it', async () => {
		const { ask, asks } = gated();
		const seed = new StepsBook(ask);
		seed.update({ a: watched(5) });
		asks[0].answer(true);
		await seed.settled();
		const book = new StepsBook(ask);
		book.update({ a: watched(9) });
		book.update({ a: watched(5) });
		expect(book.now('a')?.resume.episode).toBe(6);
		asks[1].answer(true);
		await book.settled();
		expect(book.now('a')?.resume.episode).toBe(6);
	});

	it('draws no older answer over one taken at once, while a newer place is out', async () => {
		const { ask, asks } = gated();
		const seed = new StepsBook(ask);
		seed.update({ a: watched(5) });
		asks[0].answer(true);
		await seed.settled();
		const book = new StepsBook(ask);
		book.update({ a: watched(9) });
		// Answered before: taken at once, though the ask for 9 is out.
		book.update({ a: watched(5) });
		expect(book.of('a')?.resume.episode).toBe(6);
		// A place nobody answered yet: asked once the ask out answers.
		book.update({ a: watched(7) });
		asks[1].answer(true);
		await Promise.resolve();
		await Promise.resolve();
		// The answer for 9 is older than the one drawn: it is kept for
		// its place, and not drawn.
		expect(book.of('a')?.resume.episode).toBe(6);
		expect(book.drawAnswered('a', watched(9))?.resume.episode).toBe(10);
		await vi.waitFor(() => expect(asks).toHaveLength(3));
		asks[2].answer(true);
		await book.settled();
		expect(book.of('a')?.resume.episode).toBe(8);
		expect(book.now('a')?.resume.episode).toBe(8);
	});

	it('takes an answer that is not a list of answers for a failed one, and asks again when acted on', async () => {
		// A backend answering in some other shape (one from another
		// version, say) must not leave the question out for good, which
		// would leave every action waiting on it waiting forever, nor
		// have what it sent taken for answers.
		const answers: unknown[] = [undefined, 'x'];
		const ask = vi.fn(async (a: StepsAsk[]) =>
			answers.length > 0 ? (answers.shift() as Steps[]) : fakeSteps(a)
		);
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		const settled = await Promise.race([
			book.settled().then(() => true),
			new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 200))
		]);
		expect(settled).toBe(true);
		expect(book.now('a')).toBeUndefined();
		// A string as long as the asks is no list of answers either.
		expect(await book.when('a')).toBeUndefined();
		expect(await book.when('a')).toMatchObject({ resume: { episode: 6 } });
		expect(ask).toHaveBeenCalledTimes(3);
	});

	it('hands its reader a signal the page aborts as it goes, and draws nothing after', async () => {
		const signals: (AbortSignal | undefined)[] = [];
		let answer!: () => void;
		const ask = vi.fn(
			(a: StepsAsk[], opts?: { signal?: AbortSignal }) =>
				new Promise<Steps[]>((resolve) => {
					signals.push(opts?.signal);
					answer = () => resolve(fakeSteps(a));
				})
		);
		const book = new StepsBook(ask);
		book.update({ a: watched(3) });
		expect(signals[0]?.aborted).toBe(false);
		// The page going ends the book (`end`).
		(book as StepsBook & { end?: () => void }).end?.();
		expect(signals[0]?.aborted).toBe(true);
		answer();
		await book.settled();
		expect(book.of('a')).toBeUndefined();
		book.update({ a: watched(4) });
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('asks nothing more when the answer for an older place answers the place held now', async () => {
		// Two viewers asked about; one leaves while the question is out.
		// The answer lands for both, which answers the one left too.
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5), b: watched(7) });
		book.update({ a: watched(5) });
		asks[0].answer(true);
		await vi.waitFor(() => expect(book.now('a')?.resume.episode).toBe(6));
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('asks nothing once ended, even to settle after a failure', async () => {
		// A reader that does not heed the signal is asked no more either.
		const ask = vi.fn(async (): Promise<Steps[]> => {
			throw new Error('down');
		});
		const book = new StepsBook(ask);
		book.update({ a: watched(3) });
		await book.settled();
		expect(ask).toHaveBeenCalledTimes(1);
		book.end();
		await book.settled();
		expect(await book.when('a')).toBeUndefined();
		expect(ask).toHaveBeenCalledTimes(1);
	});

	it('asks again by itself after a pause once an ask failed, and draws what it answers', async () => {
		vi.useFakeTimers();
		try {
			const { ask, asks } = gated();
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			asks[0].answer(false);
			await vi.advanceTimersByTimeAsync(0);
			expect(book.of('a')).toBeUndefined();
			await vi.advanceTimersByTimeAsync(4_999);
			expect(asks).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(1);
			expect(asks).toHaveLength(2);
			asks[1].answer(true);
			await vi.advanceTimersByTimeAsync(0);
			expect(book.of('a')?.resume.episode).toBe(6);
			// Answered: nothing more is asked.
			await vi.advanceTimersByTimeAsync(120_000);
			expect(asks).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('takes a list holding no answer for a failed one: says so, and asks again after the pause', async () => {
		// A list holding something that is no answer is a failed answer,
		// as one that is no list is. The question must not stay out for
		// good, which would leave the page and every action on it waiting,
		// nor escape as a rejection nobody handles.
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const answers: unknown[] = [[null]];
			const ask = vi.fn(async (a: StepsAsk[]) =>
				answers.length > 0 ? (answers.shift() as Steps[]) : fakeSteps(a)
			);
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			expect(book.failed()).toBe(true);
			expect(book.now('a')).toBeUndefined();
			expect(logged).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(5_000);
			expect(ask).toHaveBeenCalledTimes(2);
			expect(book.now('a')?.resume.episode).toBe(6);
			expect(book.failed()).toBe(false);
			expect(logged).not.toHaveBeenCalled();
			book.end();
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});

	it('takes a reader that throws as it is asked for a failed ask, and settles an action on nothing', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			let throwing = true;
			const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
				if (throwing) throw new Error('unreadable');
				return Promise.resolve(fakeSteps(a));
			});
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await book.settled();
			expect(book.failed()).toBe(true);
			expect(logged).toHaveBeenCalledTimes(1);
			// An action while the reader still throws settles on nothing.
			expect(await book.when('a')).toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(2);
			// An action asks again, and is answered once the reader is.
			throwing = false;
			expect(await book.when('a')).toMatchObject({ resume: { episode: 6 } });
			expect(book.failed()).toBe(false);
			book.end();
		} finally {
			logged.mockRestore();
		}
	});

	it('asks for a place the page moves to in the turns after an answer is drawn', async () => {
		// A page reacts to the answer drawn a few turns on (an effect),
		// and may hold a new place then: it is asked, not left out because
		// the question just answered had not yet been put down.
		for (let turns = 0; turns < 6; turns += 1) {
			const { ask, asks } = gated();
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			asks[0].answer(true);
			while (!book.of('a')) await Promise.resolve();
			for (let t = 0; t < turns; t += 1) await Promise.resolve();
			book.update({ a: watched(6) });
			await vi.waitFor(() => expect(asks).toHaveLength(2));
			book.end();
		}
	});

	it('asks for the place the page moved to when the answer for the one it left throws, and says no failure for it', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const asks: { asks: StepsAsk[]; answer: (steps: unknown) => void }[] = [];
			const ask = vi.fn(
				(a: StepsAsk[]) =>
					new Promise<Steps[]>((resolve) =>
						asks.push({ asks: a, answer: (s) => resolve(s as Steps[]) })
					)
			);
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			book.update({ a: watched(6) });
			// The answer for the place left cannot be kept.
			asks[0].answer([unreadable()]);
			await vi.waitFor(() => expect(asks).toHaveLength(2));
			expect(asks[1].asks).toEqual([watched(6)]);
			expect(book.failed()).toBe(false);
			expect(logged).toHaveBeenCalledTimes(1);
			asks[1].answer(fakeSteps(asks[1].asks));
			expect(await book.when('a')).toMatchObject({ resume: { episode: 7 } });
			book.end();
		} finally {
			logged.mockRestore();
		}
	});

	it('takes a list holding no answer, read while what the sources keep changed, for a failed one', async () => {
		// Read against facts since moved, an answer is not kept, so
		// nothing reads it before it would be drawn: a list holding
		// something that is no answer must fail there too, not leave the
		// question out for good.
		let first = true;
		const ask = vi.fn(async (a: StepsAsk[]): Promise<Steps[]> => {
			if (!first) return fakeSteps(a);
			first = false;
			factsSeen(`moved-${Math.random()}`);
			factsSeen(`moved-${Math.random()}`);
			return [null] as unknown as Steps[];
		});
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		await book.settled();
		expect(book.failed()).toBe(true);
		expect(book.now('a')).toBeUndefined();
		book.update({ a: watched(6) });
		expect(await book.when('a')).toMatchObject({ resume: { episode: 7 } });
		expect(ask).toHaveBeenCalledTimes(2);
		book.end();
	});

	it('pauses from the first again once a place is drawn from what was kept', async () => {
		vi.useFakeTimers();
		try {
			const { ask, asks } = gated();
			const book = new StepsBook(ask);
			book.update({ a: watched(3) });
			asks[0].answer(true);
			await vi.advanceTimersByTimeAsync(0);
			book.update({ a: watched(4) });
			asks[1].answer(false);
			await vi.advanceTimersByTimeAsync(5_000);
			asks[2].answer(false);
			await vi.advanceTimersByTimeAsync(0);
			// Pausing fifteen seconds now; the page goes back to a kept place.
			book.update({ a: watched(3) });
			await vi.advanceTimersByTimeAsync(15_000);
			book.update({ a: watched(9) });
			asks[asks.length - 1].answer(false);
			await vi.advanceTimersByTimeAsync(0);
			const before = asks.length;
			await vi.advanceTimersByTimeAsync(5_000);
			expect(asks.length).toBe(before + 1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks nothing by itself once ended after a failed ask', async () => {
		vi.useFakeTimers();
		try {
			const { ask, asks } = gated();
			const book = new StepsBook(ask);
			book.update({ a: watched(7) });
			asks[0].answer(false);
			await vi.advanceTimersByTimeAsync(0);
			book.end();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(asks).toHaveLength(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks for a place the page moved to while a failed ask was out', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		book.update({ a: watched(6) });
		asks[0].answer(false);
		await vi.waitFor(() => expect(asks).toHaveLength(2));
		expect(asks[1].asks).toEqual([watched(6)]);
		asks[1].answer(true);
		await book.settled();
		expect(book.now('a')?.resume.episode).toBe(7);
	});

	it('draws the answer for the place the page came back to, asking for it once', async () => {
		const { ask, asks } = gated();
		const seed = new StepsBook(ask);
		seed.update({ a: watched(5) });
		asks[0].answer(true);
		await seed.settled();
		const book = new StepsBook(ask);
		book.update({ a: watched(9) });
		book.update({ a: watched(5) });
		// Back to the place still out.
		book.update({ a: watched(9) });
		asks[1].answer(true);
		await book.settled();
		expect(book.now('a')?.resume.episode).toBe(10);
		expect(ask).toHaveBeenCalledTimes(2);
	});

	it('draws for a viewer what its reader answered for the place it reads as now', async () => {
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve(fakeSteps(a)));
		const first = new StepsBook(ask);
		first.update({ a: watched(5) });
		await first.settled();
		const book = new StepsBook(ask);
		expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
		expect(book.drawAnswered('a', watched(6))).toBeUndefined();
		book.update({ a: watched(6) });
		await book.settled();
		expect(book.drawAnswered('a', watched(6))?.resume.episode).toBe(7);
		// Not answered for the place it reads as now: nothing, not the
		// latest answer, which is another question's.
		expect(book.drawAnswered('a', watched(8))).toBeUndefined();
		const other = new StepsBook((a) => Promise.resolve(fakeSteps(a)));
		expect(other.drawAnswered('a', watched(5))).toBeUndefined();
	});

	it("draws the latest answer only for the viewer's question it answered", async () => {
		// A viewer whose question changed while it is out draws nothing
		// from the answer before; one whose question did not, still its.
		const asks: { settle: () => void }[] = [];
		const ask = vi.fn(
			(a: StepsAsk[]) =>
				new Promise<Steps[]>((resolve) => asks.push({ settle: () => resolve(fakeSteps(a)) }))
		);
		const book = new StepsBook(ask);
		book.update({ a: watched(5), b: watched(2) });
		asks[0].settle();
		await book.settled();
		// The answers are kept: forget them, so the drawn answer alone
		// can say anything.
		factsSeen('draw-own-question');
		book.update({ a: watched(8), b: watched(2) });
		expect(book.drawAnswered('a', watched(8))).toBeUndefined();
		expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
		expect(book.drawAnswered('b', watched(2))?.resume.episode).toBe(3);
		asks[1].settle();
		await book.settled();
		expect(book.drawAnswered('a', watched(8))?.resume.episode).toBe(9);
	});
});

describe('StepsBook and an answer that says when to ask again', () => {
	it('asks again once the answer has lapsed, in any book', async () => {
		// A step on a plain hole closed reads notes that lapse: the
		// backend says how long the answer holds.
		vi.useFakeTimers({ toFake: ['Date'] });
		try {
			vi.setSystemTime(1_000_000);
			const ask = vi.fn((a: StepsAsk[]) =>
				Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 60 })))
			);
			const first = new StepsBook(ask);
			first.update({ a: watched(5) });
			await first.settled();
			const soon = new StepsBook(ask);
			soon.update({ a: watched(5) });
			expect(soon.now('a')?.resume.episode).toBe(6);
			expect(ask).toHaveBeenCalledTimes(1);
			vi.setSystemTime(1_000_000 + 60_000);
			const later = new StepsBook(ask);
			expect(later.drawAnswered('a', watched(5))).toBeUndefined();
			later.update({ a: watched(5) });
			await later.settled();
			expect(ask).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook drawing an answer that says when to ask again', () => {
	it('asks its own question again once the answer it draws has lapsed', async () => {
		// A player left open on an episode whose Next a plain hole closed
		// asks again once the backend's minute is up, and draws the new
		// answer.
		vi.useFakeTimers();
		try {
			vi.setSystemTime(2_000_000);
			let closed = true;
			const ask = vi.fn((a: StepsAsk[]) =>
				Promise.resolve(
					fakeSteps(a).map((steps) => (closed ? { ...steps, recheck_in: 60 } : { ...steps }))
				)
			);
			const book = new StepsBook(ask);
			book.update({ a: { cap: 12, playing: 5 } });
			await book.settled();
			expect(ask).toHaveBeenCalledTimes(1);
			expect(book.of('a')?.recheck_in).toBe(60);
			closed = false;
			await vi.advanceTimersByTimeAsync(59_000);
			expect(ask).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1_000);
			await book.settled();
			expect(ask).toHaveBeenCalledTimes(2);
			expect(book.of('a')?.recheck_in).toBeUndefined();
			expect(book.now('a')?.recheck_in).toBeUndefined();
			// An answer that says nothing of asking again is asked no more.
			await vi.advanceTimersByTimeAsync(10 * 60_000);
			expect(ask).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks again for a place come back to whose answer lapsed while the page held another', async () => {
		// The answer drawn lapses while the question for the place the
		// page moved to keeps failing; back on the place drawn, the page
		// asks for it again rather than go on drawing what lapsed.
		vi.useFakeTimers();
		try {
			vi.setSystemTime(3_000_000);
			const ask = vi.fn((a: StepsAsk[]) =>
				a[0].playing === 6
					? Promise.reject(new Error('down'))
					: Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 60 })))
			);
			const fives = () => ask.mock.calls.filter(([a]) => a[0].playing === 5).length;
			const book = new StepsBook(ask);
			book.update({ a: { cap: 12, playing: 5 } });
			await book.settled();
			book.update({ a: { cap: 12, playing: 6 } });
			await vi.advanceTimersByTimeAsync(61_000);
			expect(fives()).toBe(1);
			book.update({ a: { cap: 12, playing: 5 } });
			await vi.advanceTimersByTimeAsync(10_000);
			expect(fives()).toBe(2);
			expect(book.now('a')?.recheck_in).toBe(60);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks again when a kept answer lapses, not a full interval after a book took it', async () => {
		// A player opened 50 seconds after another page was answered for
		// the same place draws that answer at once; it lapses at the
		// backend's minute, so the Next it closed is asked about again
		// then, not 60 seconds after the player opened.
		vi.useFakeTimers();
		try {
			vi.setSystemTime(4_000_000);
			const ask = vi.fn((a: StepsAsk[]) =>
				Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 60 })))
			);
			const first = new StepsBook(ask);
			first.update({ a: { cap: 12, playing: 8 } });
			await first.settled();
			first.end();
			await vi.advanceTimersByTimeAsync(50_000);
			const book = new StepsBook(ask);
			book.update({ a: { cap: 12, playing: 8 } });
			expect(book.now('a')?.recheck_in).toBe(60);
			expect(ask).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(9_999);
			expect(ask).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			await book.settled();
			expect(ask).toHaveBeenCalledTimes(2);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('asks nothing again once the page has gone', async () => {
		vi.useFakeTimers();
		try {
			const ask = vi.fn((a: StepsAsk[]) =>
				Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 60 })))
			);
			const book = new StepsBook(ask);
			book.update({ a: { cap: 12, playing: 7 } });
			await book.settled();
			book.end();
			await vi.advanceTimersByTimeAsync(120_000);
			expect(ask).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook.drawAnswered', () => {
	it('draws nothing from an answer that lapsed while it is asked again, and the new one once in', async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			let held: (() => void) | null = null;
			const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
				calls += 1;
				if (calls === 1)
					return Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })));
				return new Promise<Steps[]>((resolve) => (held = () => resolve(fakeSteps(a))));
			});
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
			// Lapsed and asked again: nothing.
			await vi.advanceTimersByTimeAsync(30_000);
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			// Answered again: drawn.
			held!();
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook.drawAnswered, with the clock behind the lapse', () => {
	it('draws nothing from the answer kept for the question while it is asked again', async () => {
		// The answer lapses by a timer; what is kept lapses by the clock.
		// Asking again drops what was kept, so a clock stepped back
		// afterwards brings nothing back while the question is out.
		vi.useFakeTimers();
		try {
			let calls = 0;
			const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
				calls += 1;
				if (calls === 1)
					return Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })));
				return new Promise<Steps[]>(() => {});
			});
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
			const answeredAt = Date.now();
			await vi.advanceTimersByTimeAsync(30_000);
			expect(ask).toHaveBeenCalledTimes(2);
			vi.setSystemTime(answeredAt);
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			expect(new StepsBook(ask).drawAnswered('a', watched(5))).toBeUndefined();
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook.drawAnswered, once its answer lapsed', () => {
	it('draws nothing from the answer for the place held now once it lapsed, nor for another place', async () => {
		vi.useFakeTimers();
		try {
			let calls = 0;
			const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
				calls += 1;
				if (calls === 1)
					return Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })));
				return Promise.reject(new Error('down'));
			});
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			// Answered and current: the answer itself.
			expect(book.now('a')?.resume.episode).toBe(6);
			expect(book.drawAnswered('a', watched(5))).toBe(book.now('a'));
			// Lapsed and asked again: nothing while the question is out.
			let held!: () => void;
			ask.mockImplementationOnce(
				() => new Promise<Steps[]>((_, reject) => (held = () => reject(new Error('down'))))
			);
			await vi.advanceTimersByTimeAsync(30_000);
			expect(book.now('a')).toBeUndefined();
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			// Failed again: still nothing.
			held();
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			// Another place: the lapsed answer is not its answer.
			book.update({ a: watched(7) });
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(7))).toBeUndefined();
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("StepsBook.drawAnswered, for the page's own question", () => {
	it("is the answer to the page's own question, none once it lapsed, and none while another is out", async () => {
		vi.useFakeTimers();
		try {
			const asks: { settle: () => void }[] = [];
			const ask = vi.fn(
				(a: StepsAsk[]) =>
					new Promise<Steps[]>((resolve) =>
						asks.push({
							settle: () => resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })))
						})
					)
			);
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			asks[0].settle();
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
			// Lapsed, the same question asked again: none.
			await vi.advanceTimersByTimeAsync(30_000);
			expect(asks).toHaveLength(2);
			expect(book.now('a')).toBeUndefined();
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			// Another question out: none, not the answer before.
			book.update({ a: watched(8) });
			expect(book.drawAnswered('a', watched(8))).toBeUndefined();
			asks[1].settle();
			await vi.advanceTimersByTimeAsync(0);
			asks[2].settle();
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(8))?.resume.episode).toBe(9);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook.drawAnswered, a lapsed answer across places', () => {
	it('is no answer for another place, nor for its own once back there and asked again', async () => {
		vi.useFakeTimers();
		try {
			const asks: { asks: StepsAsk[]; settle: (ok: boolean) => void }[] = [];
			const ask = vi.fn(
				(a: StepsAsk[]) =>
					new Promise<Steps[]>((resolve, reject) => {
						asks.push({
							asks: a,
							settle: (ok) =>
								ok
									? resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })))
									: reject(new Error('down'))
						});
					})
			);
			const book = new StepsBook(ask);
			// Place A (5) answered, saying to ask again in 30 seconds.
			book.update({ a: watched(5) });
			asks[0].settle(true);
			await vi.advanceTimersByTimeAsync(0);
			// The page moves to B (8), whose question is out, and A lapses.
			book.update({ a: watched(8) });
			await vi.advanceTimersByTimeAsync(30_000);
			expect(book.drawAnswered('a', watched(8))).toBeUndefined();
			// B's question fails: a failure for B, not for A.
			asks[1].settle(false);
			await vi.advanceTimersByTimeAsync(0);
			// Back at A, asked again: nothing while that is out, then A's
			// new answer.
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			expect(asks.at(-1)?.asks[0].last_watched).toBe(5);
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			asks.at(-1)!.settle(true);
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('a', watched(5))?.resume.episode).toBe(6);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("StepsBook.drawAnswered, once a lapsed answer's question failed in another place", () => {
	it('draws it for no viewer, whether its question failed there or not', async () => {
		vi.useFakeTimers();
		try {
			const asks: { asks: StepsAsk[]; settle: (ok: boolean) => void }[] = [];
			const ask = vi.fn(
				(a: StepsAsk[]) =>
					new Promise<Steps[]>((resolve, reject) => {
						asks.push({
							asks: a,
							settle: (ok) =>
								ok
									? resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })))
									: reject(new Error('down'))
						});
					})
			);
			const book = new StepsBook(ask);
			// Place A: x at 5, y at 3, answered, saying to ask again in 30
			// seconds.
			book.update({ x: watched(5), y: watched(3) });
			asks[0].settle(true);
			await vi.advanceTimersByTimeAsync(0);
			// y moves: place B, x unchanged, is asked; A lapses meanwhile.
			book.update({ x: watched(5), y: watched(4) });
			await vi.advanceTimersByTimeAsync(30_000);
			expect(asks).toHaveLength(2);
			expect(book.drawAnswered('x', watched(5))).toBeUndefined();
			// B fails, past its waits: x's question, asked in it, failed.
			asks[1].settle(false);
			await vi.advanceTimersByTimeAsync(0);
			expect(book.failed()).toBe(true);
			expect(book.drawAnswered('x', watched(5))).toBeUndefined();
			expect(book.drawAnswered('y', watched(4))).toBeUndefined();
			// Back at A, asked again: neither y's question there, which did
			// not fail, nor x's, which did, until answered.
			book.update({ x: watched(5), y: watched(3) });
			expect(book.drawAnswered('y', watched(3))).toBeUndefined();
			expect(book.drawAnswered('x', watched(5))).toBeUndefined();
			asks.at(-1)!.settle(true);
			await vi.advanceTimersByTimeAsync(0);
			expect(book.drawAnswered('y', watched(3))?.resume.episode).toBe(4);
			expect(book.drawAnswered('x', watched(5))?.resume.episode).toBe(6);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('StepsBook.failed', () => {
	it('says the question for the place held now failed, and no longer once it is answered', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		expect(book.failed()).toBe(false);
		asks[0].answer(false);
		await book.settled();
		expect(book.failed()).toBe(true);
		// Asked again, it still says so while the question is out: nothing
		// is known yet.
		const acted = book.when('a');
		expect(book.failed()).toBe(true);
		asks[1].answer(true);
		await acted;
		expect(book.failed()).toBe(false);
		book.end();
	});

	it('is no failure for a place the page moved to, nor for one come back to and asked again', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(false);
		await book.settled();
		expect(book.failed()).toBe(true);
		book.update({ a: watched(6) });
		expect(book.failed()).toBe(false);
		asks[1].answer(true);
		await book.settled();
		book.update({ a: watched(5) });
		expect(book.failed()).toBe(false);
		asks[2].answer(false);
		await book.settled();
		expect(book.failed()).toBe(true);
		book.end();
	});

	it('is no failure once a later answer was drawn, when that answer lapses and is asked again', async () => {
		// With the video sources on, an answer that read what lapses is
		// asked again when it does: an earlier failure for the place says
		// nothing of that question.
		vi.useFakeTimers();
		try {
			let calls = 0;
			const ask = vi.fn((a: StepsAsk[]): Promise<Steps[]> => {
				calls += 1;
				if (calls === 1) return Promise.reject(new Error('down'));
				if (calls === 2)
					return Promise.resolve(fakeSteps(a).map((steps) => ({ ...steps, recheck_in: 30 })));
				return new Promise<Steps[]>(() => {});
			});
			const book = new StepsBook(ask);
			book.update({ a: watched(5) });
			await vi.advanceTimersByTimeAsync(0);
			expect(book.failed()).toBe(true);
			await book.when('a');
			expect(book.failed()).toBe(false);
			// The answer lapses, and its question is out again.
			await vi.advanceTimersByTimeAsync(30_000);
			expect(calls).toBe(3);
			expect(book.drawAnswered('a', watched(5))).toBeUndefined();
			expect(book.failed()).toBe(false);
			book.end();
		} finally {
			vi.useRealTimers();
		}
	});

	it('is no failure while an older place is drawn and the one held now is out', async () => {
		const { ask, asks } = gated();
		const book = new StepsBook(ask);
		book.update({ a: watched(5) });
		asks[0].answer(true);
		await book.settled();
		book.update({ a: watched(6) });
		expect(book.failed()).toBe(false);
		asks[1].answer(false);
		await book.settled();
		// The answer drawn is for another place: the one held now failed.
		expect(book.of('a')?.resume.episode).toBe(6);
		expect(book.failed()).toBe(true);
		book.end();
	});
});

describe('StepsBook, once a backend response says what the sources keep changed', () => {
	/** A reader that steps back from episode 3 to episode 2 until a
	 *  download finds episodes 1–2 one video, then to that video's
	 *  episode 1. */
	function joinedLater() {
		const state = { joined: false };
		const ask = vi.fn((a: StepsAsk[]) =>
			Promise.resolve(
				fakeSteps(a).map((steps) =>
					state.joined && steps.around
						? { ...steps, around: { ...steps.around, previous: { episode: 1, open: true } } }
						: steps
				)
			)
		);
		return { ask, state };
	}
	const on = { aniGui: { flags: { video_sources: true } } };
	const playing: StepsAsk = { cap: 12, playing: 3 };
	let said = 0;
	/** A backend response saying its count of changes moved once, in a
	 *  window launched with the switch `on` (else off). */
	function changed(switchOn = true) {
		if (switchOn) vi.stubGlobal('window', on);
		try {
			factsSeen(`changed-${++said}`);
		} finally {
			vi.unstubAllGlobals();
		}
	}
	// The count the backend said first: where the renderer starts.
	changed(false);

	/** A book that has answered where the viewer goes from episode 3. */
	async function answered(ask: (a: StepsAsk[]) => Promise<Steps[]>) {
		const book = new StepsBook(ask);
		book.update({ player: playing });
		await book.settled();
		expect(book.now('player')?.around?.previous.episode).toBe(2);
		return book;
	}

	it('acts on no answer from before the change, and asks the same question again for the new one', async () => {
		// Episode 3 plays, and Previous names episode 2. A download then
		// finds episodes 1–2 are one video: the page asks the same, but
		// Previous must open that video at episode 1.
		const { ask, state } = joinedLater();
		const book = await answered(ask);
		state.joined = true;
		changed();
		book.update({ player: playing });
		expect(book.now('player')).toBeUndefined();
		// Still named while it is asked again: nothing blinks away.
		expect(book.drawAnswered('player', playing)?.around?.previous.episode).toBe(2);
		expect((await book.when('player'))?.around?.previous.episode).toBe(1);
		expect(book.drawAnswered('player', playing)?.around?.previous.episode).toBe(1);
		expect(ask).toHaveBeenCalledTimes(2);
		book.end();
	});

	it('draws the new answer by itself, the page asking nothing', async () => {
		// The player's Previous label is drawn from the book: the change
		// is heard as it is said, not at the next press.
		const { ask, state } = joinedLater();
		const book = await answered(ask);
		state.joined = true;
		changed();
		await vi.waitFor(() => expect(book.now('player')?.around?.previous.episode).toBe(1));
		expect(book.drawAnswered('player', playing)?.around?.previous.episode).toBe(1);
		expect(ask).toHaveBeenCalledTimes(2);
		book.end();
	});

	it('acts on no answer read while the change was said, and asks its question again', async () => {
		// The response saying it lands while the question is out: the
		// answer read before it still names episode 2.
		const { ask: reads, state } = joinedLater();
		let first = true;
		const ask = vi.fn(async (a: StepsAsk[]) => {
			const steps = await reads(a);
			if (first) {
				first = false;
				state.joined = true;
				changed();
			}
			return steps;
		});
		const book = new StepsBook(ask);
		book.update({ player: playing });
		expect((await book.when('player'))?.around?.previous.episode).toBe(1);
		expect(ask).toHaveBeenCalledTimes(2);
		book.end();
	});

	it('leaves what it draws untouched when the question asked again answers the same', async () => {
		// A change that moves no step: the page must not draw anew, or
		// whatever reads the answer (a warm of the episode it names) runs
		// again for nothing.
		const { ask } = joinedLater();
		const book = await answered(ask);
		const drawn = book.of('player');
		changed();
		expect((await book.when('player'))?.around?.previous.episode).toBe(2);
		expect(ask).toHaveBeenCalledTimes(2);
		expect(book.of('player')).toBe(drawn);
		book.end();
	});

	it('asks nothing again with the switch off, where nothing the steps read can change', async () => {
		const { ask } = joinedLater();
		const book = await answered(ask);
		changed(false);
		book.update({ player: playing });
		expect(book.now('player')?.around?.previous.episode).toBe(2);
		expect((await book.when('player'))?.around?.previous.episode).toBe(2);
		expect(ask).toHaveBeenCalledTimes(1);
		book.end();
	});

	it('asks nothing again when a play settles: the backend says whether it changed anything', async () => {
		// A play or a warm that settled, answered or failed, may have
		// written nothing the steps read; asking again for each would ask
		// once per warm, and redraw for a warm that failed.
		const { ask } = joinedLater();
		const book = await answered(ask);
		sourcesAsked(on);
		expect((await book.when('player'))?.around?.previous.episode).toBe(2);
		expect(ask).toHaveBeenCalledTimes(1);
		book.end();
	});

	it('asks nothing for a page that holds nobody, nor once the page has gone', async () => {
		const { ask } = joinedLater();
		const empty = new StepsBook(ask);
		empty.update({});
		const gone = await answered(ask);
		gone.end();
		changed();
		await empty.settled();
		expect(ask).toHaveBeenCalledTimes(1);
		empty.end();
	});
});
