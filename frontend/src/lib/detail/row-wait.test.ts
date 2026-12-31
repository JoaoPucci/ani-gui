// The show page's wait for the history row Play and Change go on from,
// with the press it holds: a wait that ends before the row is in never
// lets the press go on as for a show never watched, and says so.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { rowSettled, type RowWaitDeps } from './row-wait';
import { pressPlay, type PlayPressDeps } from './play-press';
import { openChangeShow } from './change-show';

/** How the wait ends: the row in, the bound passed with it still out,
 *  or the visit left during it. */
type End = 'in' | 'timeout' | 'left';

/** A wait that ends as `end`, with another action owning the page
 *  after it when `busy`. */
function waitOf(end: End, busy = false) {
	let held = true;
	const deps = {
		claim: () => () => held,
		waiting: vi.fn<(on: boolean) => void>(),
		settled: vi.fn(async (current: () => boolean) => {
			if (end === 'left') held = false;
			return end === 'in' && current();
		}),
		busy: () => busy,
		timedOut: vi.fn()
	} satisfies RowWaitDeps;
	return deps;
}

type S = { resume: { episode: number } };

/** Play on a page whose row is out at the press, the answer naming
 *  episode 1, as for a show never watched. */
function playPage(wait: RowWaitDeps) {
	return {
		held: () => false,
		refreshing: () => true,
		rowSettled: () => rowSettled(wait),
		known: () => true,
		unlisted: () => false,
		ask: vi.fn((from: (episode: number) => void) => from(1)),
		beyond: () => false,
		recheck: vi.fn(),
		steps: (): S | undefined => undefined,
		openedInside: () => null,
		start: vi.fn()
	} satisfies PlayPressDeps<S>;
}

/** Change on a page whose row is out at the press. */
function changePage(wait: RowWaitDeps) {
	return {
		playKnown: () => true,
		refreshing: () => true,
		rowSettled: () => rowSettled(wait),
		open: vi.fn()
	};
}

describe('Play, pressed while the history row is out', () => {
	it('plays once the row is in', async () => {
		const wait = waitOf('in');
		const page = playPage(wait);
		await pressPlay(page);
		expect(page.start).toHaveBeenCalledWith(1, undefined);
		expect(wait.timedOut).not.toHaveBeenCalled();
	});

	it('plays nothing when the wait ends with the row still out, and says so', async () => {
		const wait = waitOf('timeout');
		const page = playPage(wait);
		await pressPlay(page);
		expect(page.ask).not.toHaveBeenCalled();
		expect(page.start).not.toHaveBeenCalled();
		expect(wait.timedOut).toHaveBeenCalledTimes(1);
	});
});

describe('Change, pressed while the history row is out', () => {
	it('opens once the row is in', async () => {
		const wait = waitOf('in');
		const page = changePage(wait);
		await openChangeShow(page);
		expect(page.open).toHaveBeenCalledTimes(1);
	});

	it('opens nothing when the wait ends with the row still out, and says so', async () => {
		const wait = waitOf('timeout');
		const page = changePage(wait);
		await openChangeShow(page);
		expect(page.open).not.toHaveBeenCalled();
		expect(wait.timedOut).toHaveBeenCalledTimes(1);
	});
});

describe('rowSettled', () => {
	it('holds the busy look for the wait and lets it go after', async () => {
		const wait = waitOf('timeout');
		await rowSettled(wait);
		expect(wait.waiting.mock.calls).toEqual([[true], [false]]);
	});

	it('lets the busy look go when the wait throws', async () => {
		const wait = waitOf('in');
		wait.settled.mockRejectedValueOnce(new Error('boom'));
		await expect(rowSettled(wait)).rejects.toThrow('boom');
		expect(wait.waiting.mock.calls).toEqual([[true], [false]]);
	});

	it('goes on only when the row is in, the visit held and no other action owns the page', () =>
		fc.assert(
			fc.asyncProperty(
				fc.constantFrom<End>('in', 'timeout', 'left'),
				fc.boolean(),
				async (end, busy) => {
					const wait = waitOf(end, busy);
					const on = await rowSettled(wait);
					expect(on).toBe(end === 'in' && !busy);
					// Only a press still the page's says it could not go on:
					// one left behind, or overtaken by another action, says
					// nothing.
					expect(wait.timedOut).toHaveBeenCalledTimes(end === 'timeout' && !busy ? 1 : 0);
				}
			)
		));
});
