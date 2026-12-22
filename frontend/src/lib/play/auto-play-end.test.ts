import { describe, expect, it, vi } from 'vitest';
import type { Steps } from '$lib/availability/steps';
import { decideAtEnd, type AutoPlayEndDeps } from './auto-play-end';

/** An answer for the episode playing whose step on goes to `episode`. */
function answer(episode = 4, open = true): Steps {
	return {
		resume: { episode: 3 },
		around: { previous: { episode: 2, open: true }, next: { episode, open } },
		download: { from: 1, to: 12 }
	};
}

/** The page as the case sets it: auto-play on, at the end, audio known,
 *  Next open, and the steps answering `steps` (absent: not asked). */
function page(steps: Steps | undefined, over: Partial<AutoPlayEndDeps> = {}) {
	const deps = {
		audioKnown: () => true,
		stepOpen: () => true,
		withSteps: vi.fn((act: (s: Steps | undefined) => void) => act(steps)),
		enabled: () => true,
		handedOff: () => false,
		atEnd: () => true,
		advance: vi.fn(),
		unchecked: vi.fn(),
		...over
	};
	return deps;
}

describe('decideAtEnd', () => {
	it('goes on to the step the answer gives', () => {
		const deps = page(answer());
		decideAtEnd(deps);
		expect(deps.advance).toHaveBeenCalledWith(4);
		expect(deps.unchecked).not.toHaveBeenCalled();
	});

	it('asks nothing before the audio is known', () => {
		const deps = page(answer(), { audioKnown: () => false });
		decideAtEnd(deps);
		expect(deps.withSteps).not.toHaveBeenCalled();
		expect(deps.advance).not.toHaveBeenCalled();
	});

	it('says it stayed when the steps could not be asked', () => {
		const deps = page(undefined);
		decideAtEnd(deps);
		expect(deps.unchecked).toHaveBeenCalledTimes(1);
		expect(deps.advance).not.toHaveBeenCalled();
	});

	it('says it stayed when the answer names no step around the episode', () => {
		const deps = page({ ...answer(), around: undefined });
		decideAtEnd(deps);
		expect(deps.unchecked).toHaveBeenCalledTimes(1);
	});

	it('stays, saying nothing, with auto-play off, handed off, or sought back', () => {
		for (const over of [
			{ enabled: () => false },
			{ handedOff: () => true },
			{ atEnd: () => false }
		]) {
			const deps = page(undefined, over);
			decideAtEnd(deps);
			expect(deps.advance).not.toHaveBeenCalled();
			expect(deps.unchecked).not.toHaveBeenCalled();
		}
	});

	it('stays at a closed step, and where Next turned shut once the answer is in', () => {
		const closed = page(answer(4, false));
		decideAtEnd(closed);
		expect(closed.advance).not.toHaveBeenCalled();
		let open = true;
		const shut = page(answer(), {
			stepOpen: () => open,
			withSteps: vi.fn((act: (s: Steps | undefined) => void) => {
				open = false;
				act(answer());
			})
		});
		decideAtEnd(shut);
		expect(shut.advance).not.toHaveBeenCalled();
		expect(shut.unchecked).not.toHaveBeenCalled();
	});
});
