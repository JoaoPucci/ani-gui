// The download dialog's opening range: only the latest ask's answer is
// written, while the dialog is in Range and the viewer typed nothing
// since.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { rangeSeed, seedLook, type Range, type SeedState } from './range-seed';

/** An opener whose answers the case lands by hand, in any order. */
function held() {
	const out: ((range: Range | null) => void)[] = [];
	const open = vi.fn<(max: number | null, signal?: AbortSignal) => Promise<Range | null>>(
		() => new Promise((resolve) => out.push(resolve))
	);
	return { open, out };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('rangeSeed', () => {
	it('logs a dialog callback that throws as the answer is written once, and nothing rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { open, out } = held();
			const seed = rangeSeed({
				inRange: () => true,
				apply: () => {
					throw new Error('the dialog is gone');
				},
				open
			});
			seed.ask(12);
			out[0]({ start: 1, end: 12 });
			await settle();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('writes the answer to the latest ask while the dialog is in Range', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open });
		seed.ask(12);
		expect(open.mock.calls[0][0]).toBe(12);
		out[0]({ start: 1, end: 12 });
		await settle();
		expect(apply).toHaveBeenCalledWith({ start: 1, end: 12 });
	});

	it('writes nothing once the viewer typed, or the dialog left Range, or the ask failed', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		let inRange = true;
		const seed = rangeSeed({ inRange: () => inRange, apply, open });
		seed.ask(12);
		seed.typed();
		out[0]({ start: 1, end: 12 });
		seed.ask(12);
		inRange = false;
		out[1]({ start: 1, end: 12 });
		await settle();
		inRange = true;
		seed.ask(12);
		out[2](null);
		await settle();
		expect(apply).not.toHaveBeenCalled();
	});

	it('hands each ask a signal, aborted once the ask is replaced or dropped', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open });
		const signal = (i: number) => open.mock.calls[i][1];
		seed.ask(12);
		expect(signal(0)?.aborted).toBe(false);
		seed.ask(13);
		expect(signal(0)?.aborted).toBe(true);
		seed.ask(14);
		expect(signal(1)?.aborted).toBe(true);
		expect(signal(2)?.aborted).toBe(false);
		// The dialog closed, or went: the ask out is dropped.
		(seed as typeof seed & { drop?: () => void }).drop?.();
		expect(signal(2)?.aborted).toBe(true);
		out[2]({ start: 1, end: 14 });
		await settle();
		expect(apply).not.toHaveBeenCalled();
	});

	it('aborts the ask still out once the viewer types: its answer could never be written', async () => {
		const { open } = held();
		const seed = rangeSeed({ inRange: () => true, apply: vi.fn(), open });
		seed.ask(12);
		const signal = open.mock.calls[0][1];
		expect(signal?.aborted).toBe(false);
		seed.typed();
		expect(signal?.aborted).toBe(true);
	});

	it('writes no answer to an ask a later one replaced', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open });
		seed.ask(12);
		seed.ask(13);
		out[1]({ start: 1, end: 13 });
		out[0]({ start: 1, end: 12 });
		await settle();
		expect(apply.mock.calls).toEqual([[{ start: 1, end: 13 }]]);
	});

	it('keeps the ask still out when asked for the same count again', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const states: string[] = [];
		const seed = rangeSeed({ inRange: () => true, apply, open, state: (s) => states.push(s) });
		seed.ask(12);
		seed.ask(12);
		expect(open).toHaveBeenCalledTimes(1);
		expect(open.mock.calls[0][1]?.aborted).toBe(false);
		// The dialog is told again that it is out, so it holds nothing.
		expect(states).toEqual(['asking', 'asking']);
		out[0]({ start: 1, end: 12 });
		await settle();
		expect(apply.mock.calls).toEqual([[{ start: 1, end: 12 }]]);
		// Answered: the same count is asked for afresh.
		seed.ask(12);
		expect(open).toHaveBeenCalledTimes(2);
	});

	it('asks for the same count afresh once the viewer typed or the ask was dropped', () => {
		for (const end of ['typed', 'drop'] as const) {
			const { open } = held();
			const seed = rangeSeed({ inRange: () => true, apply: vi.fn(), open });
			seed.ask(null);
			seed[end]();
			seed.ask(null);
			expect(open, end).toHaveBeenCalledTimes(2);
		}
	});

	it('sends an ask only when none for the same count is out', async () => {
		type Step = { kind: 'ask'; max: number | null } | { kind: 'typed' | 'drop' | 'land' };
		const step: fc.Arbitrary<Step> = fc.oneof(
			fc.constantFrom<number | null>(null, 10, 12).map<Step>((max) => ({ kind: 'ask', max })),
			fc.constantFrom<Step>({ kind: 'typed' }, { kind: 'drop' }, { kind: 'land' })
		);
		await fc.assert(
			fc.asyncProperty(fc.array(step, { maxLength: 14 }), async (steps) => {
				const { open, out } = held();
				const apply = vi.fn();
				const seed = rangeSeed({ inRange: () => true, apply, open });
				// The model: the count of the ask still out, if any.
				let live: { max: number | null } | null = null;
				let sent = 0;
				let written = 0;
				for (const s of steps) {
					if (s.kind === 'ask') {
						if (live === null || live.max !== s.max) sent += 1;
						live = { max: s.max };
					} else if (s.kind === 'land') {
						if (live === null) continue;
						out[sent - 1]({ start: 1, end: 1 });
						await settle();
						written += 1;
						live = null;
					} else {
						seed[s.kind]();
						live = null;
					}
					if (s.kind === 'ask') seed.ask(s.max);
					expect(open).toHaveBeenCalledTimes(sent);
					expect(apply).toHaveBeenCalledTimes(written);
					// The ask still out is never cut short.
					if (live !== null) expect(open.mock.calls[sent - 1][1]?.aborted).toBe(false);
				}
			}),
			{ numRuns: 60 }
		);
	});

	it('writes at most the answer to the last ask, only when nothing came after it', async () => {
		type Step = { kind: 'ask' } | { kind: 'typed' } | { kind: 'land'; which: number };
		const step: fc.Arbitrary<Step> = fc.oneof(
			fc.constant<Step>({ kind: 'ask' }),
			fc.constant<Step>({ kind: 'typed' }),
			fc.nat(5).map<Step>((which) => ({ kind: 'land', which }))
		);
		await fc.assert(
			fc.asyncProperty(fc.array(step, { maxLength: 12 }), async (steps) => {
				const { open, out } = held();
				const apply = vi.fn();
				const seed = rangeSeed({ inRange: () => true, apply, open });
				// The model: the ask whose answer may be written, if any.
				let live: number | null = null;
				const expected: number[] = [];
				const landed = new Set<number>();
				for (const s of steps) {
					if (s.kind === 'ask') {
						seed.ask(out.length);
						live = out.length - 1;
					} else if (s.kind === 'typed') {
						seed.typed();
						live = null;
					} else if (s.which < out.length && !landed.has(s.which)) {
						landed.add(s.which);
						out[s.which]({ start: 1, end: s.which + 1 });
						if (s.which === live) expected.push(s.which + 1);
						await settle();
					}
				}
				expect(apply.mock.calls.map(([r]) => (r as Range).end)).toEqual(expected);
			}),
			{ numRuns: 60 }
		);
	});
});

describe('rangeSeed — what the dialog knows without asking', () => {
	// The range the dialog knows is the fallback for an ask that failed,
	// as the dialog opened before the backend was asked: while the ask is
	// out the inputs hold nothing (below), and the backend's answer, which
	// may differ, is written over nothing else.
	const known = (max: number | null) => ({ start: 1, end: max ?? 10 });

	it('writes nothing it knows while the ask is out, then the answer', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open, opening: known });
		seed.ask(12);
		expect(apply).not.toHaveBeenCalled();
		out[0]({ start: 2, end: 12 });
		await settle();
		expect(apply.mock.calls).toEqual([[{ start: 2, end: 12 }]]);
	});

	it('writes the range it knows when the ask fails', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open, opening: known });
		seed.ask(null);
		out[0](null);
		await settle();
		expect(apply.mock.calls).toEqual([[{ start: 1, end: 10 }]]);
	});

	it('writes nothing over what the viewer typed before the ask failed', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		const seed = rangeSeed({ inRange: () => true, apply, open, opening: known });
		seed.ask(12);
		seed.typed();
		out[0](null);
		await settle();
		expect(apply).not.toHaveBeenCalled();
	});

	it('writes nothing once the dialog left Range', async () => {
		const { open, out } = held();
		const apply = vi.fn();
		let inRange = true;
		const seed = rangeSeed({ inRange: () => inRange, apply, open, opening: known });
		seed.ask(12);
		inRange = false;
		out[0](null);
		await settle();
		expect(apply).not.toHaveBeenCalled();
	});
});

describe('rangeSeed — whether the range is still being asked for', () => {
	// While the ask is out the dialog names no range: a range it showed
	// then (the episode Download was asked from) could be taken back by
	// the answer, and a quick confirm would download it. So the seed says
	// when an ask is out, and how it ended: answered, or written from
	// what the dialog knows because the ask could not be answered.
	const known = (max: number | null) => ({ start: 1, end: max ?? 10 });

	function seeded(inRange: () => boolean = () => true) {
		const { open, out } = held();
		const apply = vi.fn();
		const states: string[] = [];
		// Handed over as a variable: what the seed says is a dependency of
		// its own.
		const deps = { inRange, apply, open, opening: known, state: (s: string) => states.push(s) };
		return { seed: rangeSeed(deps), out, apply, states };
	}

	it('says an ask is out, then that it was answered once the answer is written', async () => {
		const { seed, out, apply, states } = seeded();
		seed.ask(12);
		expect(states).toEqual(['asking']);
		out[0]({ start: 2, end: 12 });
		await settle();
		expect(apply).toHaveBeenCalledTimes(1);
		expect(states).toEqual(['asking', 'answered']);
	});

	it('says the ask went unanswered once the range it knows is written', async () => {
		const { seed, out, states } = seeded();
		seed.ask(null);
		out[0](null);
		await settle();
		expect(states).toEqual(['asking', 'unchecked']);
	});

	it('says nothing is out once the viewer types, or the dialog leaves Range or closes', async () => {
		for (const end of ['typed', 'drop'] as const) {
			const { seed, out, states } = seeded();
			seed.ask(12);
			seed[end]();
			expect(states).toEqual(['asking', 'idle']);
			out[0]({ start: 1, end: 12 });
			await settle();
			expect(states, end).toEqual(['asking', 'idle']);
		}
	});

	it('says the ask ended though the dialog could not take its answer', async () => {
		// Start download waits while an ask is out: one that never says it
		// ended would hold it busy for good.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { open, out } = held();
			const states: string[] = [];
			const deps = {
				inRange: () => true,
				apply: () => {
					throw new Error('the dialog is gone');
				},
				open,
				state: (s: string) => states.push(s)
			};
			const seed = rangeSeed(deps);
			seed.ask(12);
			out[0]({ start: 1, end: 12 });
			await settle();
			expect(states).toEqual(['asking', 'answered']);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('reads an opener that rejects as an ask that could not be answered', async () => {
		const apply = vi.fn();
		const states: string[] = [];
		const deps = {
			inRange: () => true,
			apply,
			open: () => Promise.reject(new Error('no backend')),
			opening: known,
			state: (s: string) => states.push(s)
		};
		const seed = rangeSeed(deps);
		seed.ask(12);
		await settle();
		expect(apply.mock.calls).toEqual([[{ start: 1, end: 12 }]]);
		expect(states).toEqual(['asking', 'unchecked']);
	});

	it('says an ask replaced by another is out still, and only the last ends', async () => {
		const { seed, out, states } = seeded();
		seed.ask(12);
		seed.ask(13);
		expect(states).toEqual(['asking', 'asking']);
		out[0]({ start: 1, end: 12 });
		await settle();
		expect(states).toEqual(['asking', 'asking']);
		out[1]({ start: 1, end: 13 });
		await settle();
		expect(states).toEqual(['asking', 'asking', 'answered']);
	});
});

describe('rangeSeed — a range the viewer typed', () => {
	it('is held from the typing until the next ask or drop', () => {
		const { open } = held();
		const seed = rangeSeed({ inRange: () => true, apply: vi.fn(), open });
		expect(seed.typedHeld()).toBe(false);
		seed.ask(12);
		expect(seed.typedHeld()).toBe(false);
		seed.typed();
		expect(seed.typedHeld()).toBe(true);
		seed.drop();
		expect(seed.typedHeld()).toBe(false);
		seed.typed();
		seed.ask(12);
		expect(seed.typedHeld()).toBe(false);
	});

	it('is held exactly when typing was the last thing to touch the range', () => {
		const step = fc.constantFrom('ask' as const, 'typed' as const, 'drop' as const);
		fc.assert(
			fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
				const { open } = held();
				const seed = rangeSeed({ inRange: () => true, apply: vi.fn(), open });
				for (const s of steps) {
					if (s === 'ask') seed.ask(12);
					else seed[s]();
					expect(seed.typedHeld()).toBe(s === 'typed');
				}
			})
		);
	});
});

describe('seedLook', () => {
	it('names no range and clears the inputs while the ask is out', () => {
		expect(seedLook('asking')).toEqual({ asking: true, unchecked: false, clears: true });
	});

	it('says the range written is the one known without asking', () => {
		expect(seedLook('unchecked')).toEqual({ asking: false, unchecked: true, clears: false });
	});

	it('leaves the inputs as they are once answered or idle', () => {
		for (const state of ['answered', 'idle'] as const)
			expect(seedLook(state)).toEqual({ asking: false, unchecked: false, clears: false });
	});

	it('never clears the inputs but while asking, nor says unchecked while asking (property)', () => {
		fc.assert(
			fc.property(
				fc.constantFrom<SeedState>('asking', 'answered', 'unchecked', 'idle'),
				(state) => {
					const look = seedLook(state);
					expect(look.clears).toBe(look.asking);
					expect(look.asking && look.unchecked).toBe(false);
				}
			)
		);
	});
});
