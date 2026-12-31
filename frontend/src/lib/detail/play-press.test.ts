// The show page's Play once pressed: the order of its checks, the
// episode it asks for, and what it does with the answer.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { playFrom, playHeldOf, pressPlay, type PlayPressDeps } from './play-press';

type S = { resume: { episode: number } };

/** A page Play acts on at once: nothing held, the row settled, what
 *  Play reads in, the show listed, the answer naming episode 3. */
function playPage(over: Partial<PlayPressDeps<S>> = {}, answer = 3) {
	const deps = {
		held: () => false,
		refreshing: () => false,
		rowSettled: vi.fn(async () => true),
		known: () => true,
		unlisted: () => false,
		ask: vi.fn((from: (episode: number) => void) => from(answer)),
		beyond: () => false,
		recheck: vi.fn(),
		steps: (): S | undefined => ({ resume: { episode: 3 } }),
		openedInside: vi.fn<(steps: S) => number | null>(() => null),
		start: vi.fn(),
		...over
	};
	return deps;
}

describe('pressPlay', () => {
	it('asks for the episode and plays it', async () => {
		const deps = playPage();
		await pressPlay(deps);
		expect(deps.start).toHaveBeenCalledWith(3, undefined);
		expect(deps.rowSettled).not.toHaveBeenCalled();
	});

	it('does nothing while Play has nothing to act on', async () => {
		const deps = playPage({ held: () => true });
		await pressPlay(deps);
		expect(deps.ask).not.toHaveBeenCalled();
	});

	it('waits for a row read again, and does nothing when the press lost the page or the wait ran out', async () => {
		const settled = playPage({ refreshing: () => true });
		await pressPlay(settled);
		expect(settled.rowSettled).toHaveBeenCalledTimes(1);
		expect(settled.start).toHaveBeenCalledTimes(1);

		const lost = playPage({ refreshing: () => true, rowSettled: vi.fn(async () => false) });
		await pressPlay(lost);
		expect(lost.ask).not.toHaveBeenCalled();
	});

	it('does nothing after the wait when the audio turned unlisted, the page lacks what Play reads, or Play is held now', async () => {
		for (const over of [
			{ unlisted: () => true },
			{ known: () => false },
			{
				held: (() => {
					let calls = 0;
					return () => calls++ > 0;
				})()
			}
		]) {
			const deps = playPage(over);
			await pressPlay(deps);
			expect(deps.ask).not.toHaveBeenCalled();
		}
	});
});

describe('playFrom', () => {
	it("opens Continue's episode where it begins inside a file that holds several", () => {
		const deps = playPage({ openedInside: vi.fn(() => 4) });
		playFrom(3, deps);
		expect(deps.openedInside).toHaveBeenCalledWith({ resume: { episode: 3 } });
		expect(deps.start).toHaveBeenCalledWith(3, 4);
	});

	it("reads no place for an episode other than Continue's, or before the steps are in", () => {
		const other = playPage({ openedInside: vi.fn(() => 4) });
		playFrom(5, other);
		expect(other.openedInside).not.toHaveBeenCalled();
		expect(other.start).toHaveBeenCalledWith(5, undefined);
		const none = playPage({ steps: () => undefined });
		playFrom(3, none);
		expect(none.start).toHaveBeenCalledWith(3, undefined);
	});

	it('checks a hole again rather than play it', () => {
		const deps = playPage({ beyond: (n) => n === 3 });
		playFrom(3, deps);
		expect(deps.recheck).toHaveBeenCalledWith(3);
		expect(deps.start).not.toHaveBeenCalled();
	});

	it('does nothing once Play is held', () => {
		const deps = playPage({ held: () => true });
		playFrom(3, deps);
		expect(deps.start).not.toHaveBeenCalled();
		expect(deps.recheck).not.toHaveBeenCalled();
	});

	it('plays, checks again, or does nothing, exactly one of them (property)', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.integer({ min: 1, max: 9 }),
				fc.option(fc.integer({ min: 1, max: 9 }), { nil: undefined }),
				fc.option(fc.integer({ min: 0, max: 600 }), { nil: null }),
				(held, beyond, episode, resume, inside) => {
					const deps = playPage({
						held: () => held,
						beyond: () => beyond,
						steps: () => (resume === undefined ? undefined : { resume: { episode: resume } }),
						openedInside: vi.fn(() => inside)
					});
					playFrom(episode, deps);
					const plays = !held && !beyond;
					expect(deps.start).toHaveBeenCalledTimes(plays ? 1 : 0);
					expect(deps.recheck).toHaveBeenCalledTimes(!held && beyond ? 1 : 0);
					if (plays) {
						const place = resume === episode ? (inside ?? undefined) : undefined;
						expect(deps.start).toHaveBeenCalledWith(episode, place);
					}
				}
			)
		);
	});
});

describe('playHeldOf', () => {
	it('marks an episode named that the sources do not offer, with them on, on a show aired', () => {
		expect(playHeldOf(true, false, 4, () => true)).toBe(true);
	});

	it('marks none without the sources, before anything aired, or with no episode named', () => {
		expect(playHeldOf(false, false, 4, () => true)).toBe(false);
		expect(playHeldOf(true, true, 4, () => true)).toBe(false);
		expect(playHeldOf(true, false, null, () => true)).toBe(false);
	});

	it('marks only an episode it asked about, and only with the sources on a show aired (property)', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
				fc.boolean(),
				(on, unaired, named, beyond) => {
					const asked = vi.fn(() => beyond);
					const held = playHeldOf(on, unaired, named, asked);
					// A mark is always the sources' word on the episode named.
					if (held) {
						expect(asked).toHaveBeenCalledWith(named);
						expect(on && !unaired).toBe(true);
					}
					// Off, unaired, or with nothing named, nothing is asked.
					if (!on || unaired || named === null) expect(asked).not.toHaveBeenCalled();
					// On a show aired with the sources, the answer is the mark.
					if (on && !unaired && named !== null) expect(held).toBe(beyond);
				}
			)
		);
	});
});
