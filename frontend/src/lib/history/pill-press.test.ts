// A guessed card's pill pressed on Home: the picker opens once the
// card's lines and where its Continue goes are read.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { pressPill, type PillPressDeps } from './pill-press';

/** Lets the answers already given reach what waits on them. */
const settled = async () => {
	for (let i = 0; i < 10; i++) await Promise.resolve();
};

function pillPage(over: Partial<PillPressDeps> = {}) {
	let holds = true;
	const end = vi.fn();
	const open = vi.fn<PillPressDeps['open']>();
	const deps: PillPressDeps = {
		claim: vi.fn(() => () => holds),
		lineOf: vi.fn((entry: string, drawn: string) => `${entry}:${drawn}`),
		open,
		resumeNow: vi.fn<PillPressDeps['resumeNow']>(() => 4),
		resumeWhen: vi.fn<PillPressDeps['resumeWhen']>(async () => 5),
		read: vi.fn<PillPressDeps['read']>(async () => 3),
		waiting: vi.fn(() => end),
		...over
	};
	return { deps, open, end, leave: () => (holds = false) };
}

/** The episode the picker named, as it read it on opening. */
const named = (open: ReturnType<typeof vi.fn<PillPressDeps['open']>>) => open.mock.calls[0][2]();

describe('pressPill', () => {
	it("opens the picker for the card's line once its question answers, busy meanwhile", async () => {
		const { deps, open, end } = pillPage();
		pressPill('row-1', '7', 'line-a', deps);
		expect(deps.claim).toHaveBeenCalledTimes(1);
		expect(deps.waiting).toHaveBeenCalledWith('row-1');
		expect(deps.read).toHaveBeenCalledWith('row-1');
		await settled();
		expect(end).toHaveBeenCalled();
		expect(open).toHaveBeenCalledTimes(1);
		const [line, match, , card, here] = open.mock.calls[0];
		expect([line, match, card]).toEqual(['row-1:line-a', '7', 'row-1']);
		expect(here()).toBe(true);
		expect(deps.lineOf).toHaveBeenCalledWith('row-1', 'line-a');
	});

	it('names the episode the card offers once the question asked then answers, else the one read', async () => {
		const { deps, open } = pillPage();
		pressPill('row-1', '7', 'line-a', deps);
		await settled();
		await expect(named(open)).resolves.toBe(5);

		const unanswered = pillPage({ resumeWhen: vi.fn(async () => undefined) });
		pressPill('row-1', '7', 'line-a', unanswered.deps);
		await settled();
		await expect(named(unanswered.open)).resolves.toBe(3);
	});

	it('opens naming what the card names now when its question could not be answered', async () => {
		const { deps, open } = pillPage({ read: vi.fn(async () => undefined) });
		pressPill('row-1', '7', 'line-a', deps);
		await settled();
		expect(open).toHaveBeenCalledTimes(1);
		await expect(named(open)).resolves.toBe(4);
		expect(deps.resumeWhen).not.toHaveBeenCalled();

		const none = pillPage({ read: vi.fn(async () => undefined), resumeNow: () => undefined });
		pressPill('row-1', '7', 'line-a', none.deps);
		await settled();
		await expect(named(none.open)).resolves.toBeNull();
	});

	it('opens nothing once the press lost the page while the card was read', async () => {
		const page = pillPage();
		pressPill('row-1', '7', 'line-a', page.deps);
		page.leave();
		await settled();
		expect(page.open).not.toHaveBeenCalled();
	});

	it('claims first and opens at most once, naming the answer or a fallback (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
				fc.boolean(),
				async (read, now, later, stays) => {
					const page = pillPage({
						read: vi.fn(async () => read),
						resumeNow: () => now,
						resumeWhen: vi.fn(async () => later)
					});
					pressPill('r', 'm', 'd', page.deps);
					if (!stays) page.leave();
					await settled();
					expect(page.open).toHaveBeenCalledTimes(stays ? 1 : 0);
					if (!stays) return;
					const expected = read === undefined ? (now ?? null) : (later ?? read);
					await expect(named(page.open)).resolves.toBe(expected);
				}
			)
		);
	});
});
