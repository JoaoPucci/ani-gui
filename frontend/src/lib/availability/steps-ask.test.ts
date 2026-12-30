// The steps route answers from what the page asks, on this machine, so
// a failure is the backend being briefly out of reach: the pages ask
// again a few times before they take it for an answer.

import { describe, expect, it, vi } from 'vitest';
import type { Steps, StepsAsk } from './steps';
import fc from 'fast-check';
import {
	askedAgain,
	askSteps,
	ASKED_AGAIN_AFTER,
	bounded,
	shaped,
	STEPS_TIMEOUT_MS
} from './steps-ask';
import { isAnswer } from './steps-shape';
import { fakeSteps } from '../../test/steps-fake';

const api = vi.hoisted(() => ({
	availabilitySteps: vi.fn<(a: StepsAsk[], opts?: { signal?: AbortSignal }) => Promise<Steps[]>>()
}));
vi.mock('$lib/api', () => api);

const asks: StepsAsk[] = [{ cap: 12, last_watched: 5 }];

/** A reader handed the signal of the page asking. */
type SignalledReader = (a: StepsAsk[], opts?: { signal?: AbortSignal }) => Promise<Steps[]>;

/** A reader that fails `failures` times, then answers. */
function failing(failures: number) {
	let left = failures;
	return vi.fn<(a: StepsAsk[], opts?: { signal?: AbortSignal }) => Promise<Steps[]>>(async (a) => {
		if (left > 0) {
			left -= 1;
			throw new Error('down');
		}
		return fakeSteps(a);
	});
}

describe('askedAgain', () => {
	it('answers with the first answer, asking once', async () => {
		const read = failing(0);
		const sleep = vi.fn(async () => {});
		const steps = await askedAgain(read, [5, 10], sleep)(asks);
		expect(steps[0].resume.episode).toBe(6);
		expect(read).toHaveBeenCalledTimes(1);
		expect(sleep).not.toHaveBeenCalled();
	});

	it('asks again after each wait until one answers', async () => {
		const read = failing(2);
		const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
		const steps = await askedAgain(read, [5, 10, 20], sleep)(asks);
		expect(steps[0].resume.episode).toBe(6);
		expect(read).toHaveBeenCalledTimes(3);
		expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5, 10]);
	});

	it('fails with the last failure once every wait is spent', async () => {
		const read = failing(9);
		const sleep = vi.fn<(ms: number) => Promise<void>>(async () => {});
		await expect(askedAgain(read, [5, 10], sleep)(asks)).rejects.toThrow('down');
		expect(read).toHaveBeenCalledTimes(3);
		expect(sleep.mock.calls.map(([ms]) => ms)).toEqual([5, 10]);
	});

	it('waits out each wait on the clock when no sleep is handed in', async () => {
		vi.useFakeTimers();
		try {
			const read = failing(1);
			const asked = askedAgain(read, [300])(asks);
			await vi.advanceTimersByTimeAsync(299);
			expect(read).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(1);
			const steps = await asked;
			expect(steps[0].resume.episode).toBe(6);
			expect(read).toHaveBeenCalledTimes(2);
		} finally {
			vi.useRealTimers();
		}
	});

	it('hands its signal to every ask, and asks no more once it is aborted', async () => {
		const read = failing(9);
		const left = new AbortController();
		let waited!: () => void;
		const sleep = vi.fn(() => new Promise<void>((resolve) => (waited = resolve)));
		const reader: SignalledReader = askedAgain(read, [5, 10], sleep);
		const asked = reader(asks, { signal: left.signal });
		await vi.waitFor(() => expect(sleep).toHaveBeenCalledTimes(1));
		expect(read.mock.calls[0][1]).toEqual({ signal: left.signal });
		left.abort();
		waited();
		await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('stops a wait on the clock as soon as its signal is aborted', async () => {
		vi.useFakeTimers();
		try {
			const read = failing(9);
			const left = new AbortController();
			const reader: SignalledReader = askedAgain(read, [60_000]);
			const asked = reader(asks, { signal: left.signal });
			const settled = asked.catch((e: unknown) => e);
			await vi.advanceTimersByTimeAsync(10);
			left.abort();
			await vi.advanceTimersByTimeAsync(0);
			expect(await settled).toMatchObject({ name: 'AbortError' });
			expect(read).toHaveBeenCalledTimes(1);
		} finally {
			vi.useRealTimers();
		}
	});

	it('leaves nothing listening on its signal once a wait on the clock is over', async () => {
		vi.useFakeTimers();
		try {
			const left = new AbortController();
			const listening = new Set<unknown>();
			const signal = left.signal;
			const add = signal.addEventListener.bind(signal);
			const remove = signal.removeEventListener.bind(signal);
			vi.spyOn(signal, 'addEventListener').mockImplementation((type, fn, opts) => {
				listening.add(fn);
				add(type, fn, opts);
			});
			vi.spyOn(signal, 'removeEventListener').mockImplementation((type, fn, opts) => {
				listening.delete(fn);
				remove(type, fn, opts);
			});
			const read = failing(2);
			const asked = askedAgain(read, [10, 20])(asks, { signal });
			await vi.advanceTimersByTimeAsync(40);
			await asked;
			expect(listening.size).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it('waits a few seconds in all before it gives up', () => {
		const total = ASKED_AGAIN_AFTER.reduce((a, b) => a + b, 0);
		expect(total).toBeGreaterThanOrEqual(1000);
		expect(total).toBeLessThanOrEqual(10_000);
	});
});

/** A reader that never answers: like a request to a backend that took
 *  it and never answers, it ends only when its signal is aborted, and
 *  rejects with the reason. */
function hanging() {
	return vi.fn<SignalledReader>(
		(_a, opts) =>
			new Promise<Steps[]>((_resolve, reject) => {
				const signal = opts?.signal;
				if (signal?.aborted) return reject(signal.reason);
				signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
			})
	);
}

describe('bounded', () => {
	it('gives up an ask never answered once it has waited its bound', async () => {
		const read = hanging();
		const started = Date.now();
		await expect(bounded(read, 30)(asks)).rejects.toMatchObject({ name: 'TimeoutError' });
		expect(Date.now() - started).toBeGreaterThanOrEqual(20);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('answers with an answer that comes within its bound', async () => {
		const read = failing(0);
		const steps = await bounded(read, 1000)(asks);
		expect(steps[0].resume.episode).toBe(6);
	});

	it("gives the ask up at once when the page's signal is aborted", async () => {
		const read = hanging();
		const left = new AbortController();
		const asked = bounded(read, 60_000)(asks, { signal: left.signal });
		left.abort();
		await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
	});

	it('is asked again on its waits, and fails once they are spent, when the backend never answers', async () => {
		const read = hanging();
		await expect(askedAgain(bounded(read, 10), [1, 1, 1])(asks)).rejects.toMatchObject({
			name: 'TimeoutError'
		});
		expect(read).toHaveBeenCalledTimes(4);
	});

	it('asks nothing more once the page has gone, though its bound was what ended the ask', async () => {
		const read = hanging();
		const left = new AbortController();
		const sleep = vi.fn(async () => {
			left.abort();
		});
		const asked = askedAgain(bounded(read, 10), [5], sleep)(asks, { signal: left.signal });
		await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
		expect(read).toHaveBeenCalledTimes(1);
	});
});

describe('shaped', () => {
	it('answers only one answer per ask, each naming where Continue goes, and fails anything else', async () => {
		const answer = fc.record({ resume: fc.record({ episode: fc.nat() }) });
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 3 }),
				fc.oneof(fc.jsonValue(), fc.array(fc.oneof(answer, fc.jsonValue()), { maxLength: 4 })),
				async (n, said) => {
					const asked = Array.from({ length: n }, (_, i) => ({ cap: 12, last_watched: i + 1 }));
					const read = shaped(async () => said as unknown as Steps[]);
					const whole = Array.isArray(said) && said.length === n && said.every(isAnswer);
					if (whole) expect(await read(asked)).toBe(said);
					else await expect(read(asked)).rejects.toThrow();
				}
			)
		);
	});

	it('hands the reader what it was handed', async () => {
		const read = vi.fn(async (a: StepsAsk[]) => fakeSteps(a));
		const signal = new AbortController().signal;
		await shaped(read)(asks, { signal });
		expect(read).toHaveBeenCalledWith(asks, { signal });
	});
});

describe('askSteps', () => {
	it('fails an answer whose steps around the episode playing name none, without asking again', async () => {
		try {
			api.availabilitySteps.mockResolvedValue([
				{ resume: { episode: 6 }, around: {} }
			] as unknown as Steps[]);
			await expect(askSteps(asks)).rejects.toThrow();
			expect(api.availabilitySteps).toHaveBeenCalledTimes(1);
		} finally {
			api.availabilitySteps.mockReset();
		}
	});

	it('fails an answer that names no Continue, without asking again', async () => {
		try {
			api.availabilitySteps.mockResolvedValue([{}] as unknown as Steps[]);
			await expect(askSteps(asks)).rejects.toThrow();
			expect(api.availabilitySteps).toHaveBeenCalledTimes(1);
		} finally {
			api.availabilitySteps.mockReset();
		}
	});

	it('gives each ask of the steps route up once it has waited the bound', async () => {
		const bound = new AbortController();
		const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(bound.signal);
		try {
			api.availabilitySteps.mockImplementation(hanging());
			const left = new AbortController();
			const asked = askSteps(asks, { signal: left.signal });
			const settled = asked.catch((e: unknown) => e);
			await vi.waitFor(() => expect(api.availabilitySteps).toHaveBeenCalledTimes(1));
			expect(timeout).toHaveBeenCalledWith(STEPS_TIMEOUT_MS);
			const handed = api.availabilitySteps.mock.calls[0][1]?.signal;
			expect(handed?.aborted).toBe(false);
			bound.abort(new DOMException('The bound was spent.', 'TimeoutError'));
			expect(handed?.aborted).toBe(true);
			left.abort();
			expect(await settled).toMatchObject({ name: 'AbortError' });
		} finally {
			timeout.mockRestore();
			api.availabilitySteps.mockReset();
		}
	});

	it("waits past the backend's wait for the launch's flags, and a few seconds at most", () => {
		// The route reads the mode, which waits at most three seconds for
		// the launch's flags to be decided (backend/src/flags/store.rs
		// SETTLE_LIMIT): a healthy launch's first ask must not be given up.
		const LAUNCH_FLAGS_WAIT_MS = 3000;
		expect(STEPS_TIMEOUT_MS).toBeGreaterThan(LAUNCH_FLAGS_WAIT_MS);
		expect(STEPS_TIMEOUT_MS).toBeLessThanOrEqual(5000);
	});

	it('gives a backend that never answers up within half a minute in all', () => {
		const waits = ASKED_AGAIN_AFTER.reduce((a, b) => a + b, 0);
		const asks = ASKED_AGAIN_AFTER.length + 1;
		expect(waits + asks * STEPS_TIMEOUT_MS).toBeLessThanOrEqual(30_000);
	});
});

// When a page's question gives up, for every way its four asks can go:
// a backend that refuses at once, one that takes the ask and never
// answers, one that answers. A Continue card says it could not check,
// and the show page's Play the same, at the moment the reader fails,
// so the times a tester reads off the clock ("about five seconds" when
// the backend refuses, "about twenty-five" when it hangs) are this
// model's, counted from the moment the question for what the page holds
// now is sent: a question for a place the page has since left that
// fails is asked again, from the start. The model is held to the reader
// over all 81 sequences.
describe('askSteps against its timeline (model)', () => {
	type Outcome = 'refuses' | 'hangs' | 'answers';
	const OUTCOMES: readonly Outcome[] = ['refuses', 'hangs', 'answers'];

	/** When the reader settles, from the start, and how: the model. */
	function timeline(outcomes: readonly Outcome[]): {
		answered: boolean;
		at: number;
		asked: number;
	} {
		let at = 0;
		for (let i = 0; i < outcomes.length; i += 1) {
			if (outcomes[i] === 'answers') return { answered: true, at, asked: i + 1 };
			if (outcomes[i] === 'hangs') at += 5000;
			if (i === outcomes.length - 1) return { answered: false, at, asked: i + 1 };
			at += [250, 1000, 4000][i];
		}
		throw new Error('no asks');
	}

	const sequences: Outcome[][] = [];
	for (const a of OUTCOMES)
		for (const b of OUTCOMES)
			for (const c of OUTCOMES) for (const d of OUTCOMES) sequences.push([a, b, c, d]);

	it('waits exactly the constants the model is written from', () => {
		expect(ASKED_AGAIN_AFTER).toEqual([250, 1000, 4000]);
		expect(STEPS_TIMEOUT_MS).toBe(5000);
		// What a tester reads: a refusing backend is given up after 5.25 s,
		// a hanging one after 25.25 s.
		expect(timeline(['refuses', 'refuses', 'refuses', 'refuses']).at).toBe(5250);
		expect(timeline(['hangs', 'hangs', 'hangs', 'hangs']).at).toBe(25_250);
	});

	it.each(sequences.map((s) => [s.join(' '), s] as const))(
		'settles when the model says: %s',
		async (_name, outcomes) => {
			vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
			// The bound each ask is given, on the same clock.
			const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
				const bound = new AbortController();
				setTimeout(() => bound.abort(new DOMException('The bound was spent.', 'TimeoutError')), ms);
				return bound.signal;
			});
			try {
				let asked = 0;
				api.availabilitySteps.mockImplementation((a, opts) => {
					const outcome = outcomes[asked++];
					if (outcome === 'answers') return Promise.resolve(fakeSteps(a));
					if (outcome === 'refuses') return Promise.reject(new Error('refused'));
					return hanging()(a, opts);
				});
				const started = Date.now();
				let settled: { answered: boolean; at: number } | null = null;
				void askSteps(asks).then(
					() => (settled = { answered: true, at: Date.now() - started }),
					() => (settled = { answered: false, at: Date.now() - started })
				);
				const expected = timeline(outcomes);
				// A moment before the model's time the reader still waits.
				if (expected.at > 0) {
					await vi.advanceTimersByTimeAsync(expected.at - 1);
					expect(settled).toBeNull();
				}
				await vi.advanceTimersByTimeAsync(1);
				expect(settled).toEqual({ answered: expected.answered, at: expected.at });
				expect(asked).toBe(expected.asked);
			} finally {
				timeout.mockRestore();
				api.availabilitySteps.mockReset();
				vi.useRealTimers();
			}
		}
	);
});
