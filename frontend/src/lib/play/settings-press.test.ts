// A press that needs the settings before it can act.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createSettingsPress } from './settings-press';

const WAIT_MS = 5000;
/** How soon a wait notices the viewer left. */
const LEAVE_SLICE_MS = 100;

beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }));
afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

/** A page whose settings read settles `ms` after it is asked, or never. */
function world(ms: number | null, how: 'answers' | 'fails' = 'answers') {
	const log: string[] = [];
	let busy = false;
	let here = true;
	const press = createSettingsPress({
		busy: () => busy,
		hold: (on) => {
			busy = on;
			log.push(on ? 'hold' : 'let go');
		},
		claim: () => () => here,
		gaveUp: () => log.push('gave up')
	});
	press.follow(
		new Promise((resolve, reject) => {
			if (ms === null) return;
			setTimeout(() => (how === 'fails' ? reject(new Error('down')) : resolve(undefined)), ms);
		})
	);
	return {
		press,
		log,
		act: () => log.push('act'),
		leave: () => (here = false),
		get busy() {
			return busy;
		},
		set busy(b: boolean) {
			busy = b;
		}
	};
}

const settlesAt = fc
	.option(fc.integer({ min: 1, max: WAIT_MS * 3 }), { nil: null })
	.filter((ms) => ms !== WAIT_MS);

describe('run', () => {
	it('acts once the settings are in, or gives up five seconds after the press, once either way (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				settlesAt,
				fc.constantFrom('answers' as const, 'fails' as const),
				fc.integer({ min: 0, max: WAIT_MS * 3 }),
				async (ms, how, pressedAt) => {
					fc.pre(ms === null || (ms !== pressedAt && ms !== pressedAt + WAIT_MS));
					const w = world(ms, how);
					await vi.advanceTimersByTimeAsync(pressedAt);
					void w.press.run(false, w.act);
					if (ms !== null && ms < pressedAt) {
						// In before the press: it acts at once, with no wait.
						expect(w.log).toEqual(['act']);
					} else {
						expect(w.log).toEqual(['hold']);
						const inTime = ms !== null && ms < pressedAt + WAIT_MS;
						const until = inTime ? ms - pressedAt : WAIT_MS;
						await vi.advanceTimersByTimeAsync(until - 1);
						expect(w.log).toEqual(['hold']);
						await vi.advanceTimersByTimeAsync(1);
						expect(w.log).toEqual(['hold', 'let go', inTime ? 'act' : 'gave up']);
					}
					// Settings that come after the press gave up do not bring it
					// back.
					const said = [...w.log];
					await vi.advanceTimersByTimeAsync(WAIT_MS * 4);
					expect(w.log).toEqual(said);
				}
			),
			{ numRuns: 200 }
		);
	});

	it('does nothing and says nothing once the viewer has left (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				settlesAt,
				fc.integer({ min: 0, max: WAIT_MS * 2 }),
				async (ms, leavesAt) => {
					fc.pre(leavesAt < Math.min(ms ?? Infinity, WAIT_MS));
					const w = world(ms);
					void w.press.run(false, w.act, () => w.log.push('late'));
					await vi.advanceTimersByTimeAsync(leavesAt);
					w.leave();
					// The page they are on now is not held for the one they left.
					await vi.advanceTimersByTimeAsync(LEAVE_SLICE_MS);
					expect(w.log).toEqual(['hold', 'let go']);
					await vi.advanceTimersByTimeAsync(WAIT_MS * 4);
					expect(w.log).toEqual(['hold', 'let go']);
				}
			),
			{ numRuns: 60 }
		);
	});

	it('acts at once for a show with its own audio, whatever the settings do', () => {
		const w = world(null);
		void w.press.run(true, w.act);
		expect(w.log).toEqual(['act']);
	});

	it('a press after one that gave up waits afresh, and acts at once when the settings are in', async () => {
		const w = world(WAIT_MS + 1000);
		void w.press.run(false, w.act);
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		void w.press.run(false, w.act);
		await vi.advanceTimersByTimeAsync(1000);
		expect(w.log).toEqual(['hold', 'let go', 'gave up', 'hold', 'let go', 'act']);
		void w.press.run(false, w.act);
		expect(w.log.slice(6)).toEqual(['act']);
	});

	it('starts no wait on a page another press holds', async () => {
		const w = world(1000);
		void w.press.run(false, w.act);
		void w.press.run(false, () => w.log.push('second'));
		await vi.advanceTimersByTimeAsync(1000);
		expect(w.log).toEqual(['hold', 'let go', 'act']);
	});

	it('puts back what a press took before it says it gave up', async () => {
		const w = world(null);
		void w.press.run(false, w.act, () => w.log.push('late'));
		await vi.advanceTimersByTimeAsync(WAIT_MS);
		expect(w.log).toEqual(['hold', 'let go', 'late', 'gave up']);
	});

	for (const [when, ms] of [
		['at once', null],
		['after a wait', 1000]
	] as const) {
		it(`logs a step that throws ${when}, once, and never rejects`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const w = world(ms);
			const boom = new Error('boom');
			const done = w.press.run(when === 'at once', () => {
				throw boom;
			});
			await vi.advanceTimersByTimeAsync(1000);
			await expect(done).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
			expect(w.busy).toBe(false);
		});
	}
});

describe('wait', () => {
	it('answers what came of it, holding and saying nothing (property)', async () => {
		await fc.assert(
			fc.asyncProperty(settlesAt, fc.boolean(), async (ms, leaves) => {
				const w = world(ms);
				let came: string | null = null;
				void w.press.wait()?.then((c) => (came = c));
				if (leaves) w.leave();
				const inTime = ms !== null && ms < WAIT_MS;
				const endsAt = inTime ? ms : WAIT_MS;
				const until = leaves ? Math.min(endsAt, LEAVE_SLICE_MS) : endsAt;
				await vi.advanceTimersByTimeAsync(until - 1);
				expect(came).toBeNull();
				await vi.advanceTimersByTimeAsync(1);
				expect(came).toBe(leaves ? 'left' : inTime ? 'in' : 'late');
				expect(w.log).toEqual([]);
			}),
			{ numRuns: 60 }
		);
	});

	it('is nothing once the read has settled, failed or not', async () => {
		for (const how of ['answers', 'fails'] as const) {
			const w = world(10, how);
			expect(w.press.settled).toBe(false);
			expect(w.press.wait()).not.toBeNull();
			await vi.advanceTimersByTimeAsync(10);
			expect(w.press.settled).toBe(true);
			expect(w.press.wait()).toBeNull();
		}
	});

	// The player starts a session's captions by the audio it plays in,
	// and can ask before the page has asked for its settings: such a
	// wait ends when the read the page asks for later settles, and is
	// bounded from when it began.
	it('begun before the page asks for its settings, ends when that read settles (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 0, max: WAIT_MS * 2 }),
				fc.integer({ min: 1, max: WAIT_MS * 2 }),
				fc.constantFrom('answers' as const, 'fails' as const),
				async (askedAt, takes, how) => {
					fc.pre(askedAt + takes !== WAIT_MS);
					const press = createSettingsPress({
						busy: () => false,
						hold: () => {},
						claim: () => () => true,
						gaveUp: () => {}
					});
					let came: string | null = null;
					void press.wait()?.then((c) => (came = c));
					await vi.advanceTimersByTimeAsync(askedAt);
					if (askedAt < WAIT_MS) {
						press.follow(
							new Promise((resolve, reject) =>
								setTimeout(
									() => (how === 'fails' ? reject(new Error('down')) : resolve(undefined)),
									takes
								)
							)
						);
					}
					const inTime = askedAt + takes < WAIT_MS;
					const endsAt = inTime ? askedAt + takes : WAIT_MS;
					await vi.advanceTimersByTimeAsync(Math.max(0, endsAt - askedAt - 1));
					if (endsAt - askedAt > 1) expect(came).toBeNull();
					await vi.advanceTimersByTimeAsync(WAIT_MS * 3);
					expect(came).toBe(inTime ? 'in' : 'late');
				}
			),
			{ numRuns: 60 }
		);
	});
});
