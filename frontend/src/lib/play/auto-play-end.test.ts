import { describe, expect, it, vi } from 'vitest';
import type { Steps } from '$lib/availability/steps';
import { decideAtEnd, type AutoPlayEndDeps } from './auto-play-end';
import { createAutoPlayWait } from './auto-play-wait';

/** An answer for the episode playing whose step on goes to `episode`. */
function answer(episode = 4, open = true): Steps {
	return {
		resume: { episode: 3 },
		around: { previous: { episode: 2, open: true }, next: { episode, open } },
		download: { from: 1, to: 12 }
	};
}

/** The page as the case sets it: auto-play on, at the end, audio known,
 *  Next open, nothing held, and the steps answering `steps` (absent:
 *  not asked). */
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
		heldStep: (): number | null => null,
		held: vi.fn(),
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

	it('stays, saying nothing, at a step shut for anything but a held episode, and where Next turned shut once the answer is in', () => {
		const closed = page(answer(4, false));
		decideAtEnd(closed);
		expect(closed.advance).not.toHaveBeenCalled();
		expect(closed.unchecked).not.toHaveBeenCalled();
		expect(closed.held).not.toHaveBeenCalled();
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
		expect(shut.held).not.toHaveBeenCalled();
	});

	it('stays at a step shut before a held episode, and says so', () => {
		// Next already stands shut before episode 4, held: nothing is
		// asked again.
		const before = page(answer(4, false), { stepOpen: () => false, heldStep: () => 4 });
		decideAtEnd(before);
		expect(before.withSteps).not.toHaveBeenCalled();
		expect(before.advance).not.toHaveBeenCalled();
		expect(before.unchecked).not.toHaveBeenCalled();
		expect(before.held).toHaveBeenCalledExactlyOnceWith(4);
		// The answer the end waited for shuts Next before it.
		let open = true;
		const landed = page(answer(4, false), {
			stepOpen: () => open,
			heldStep: () => (open ? null : 4),
			withSteps: vi.fn((act: (s: Steps | undefined) => void) => {
				open = false;
				act(answer(4, false));
			})
		});
		decideAtEnd(landed);
		expect(landed.advance).not.toHaveBeenCalled();
		expect(landed.unchecked).not.toHaveBeenCalled();
		expect(landed.held).toHaveBeenCalledExactlyOnceWith(4);
	});

	it('says nothing before a held episode with auto-play off, handed off, sought back, or the audio not known', () => {
		for (const over of [
			{ enabled: () => false },
			{ handedOff: () => true },
			{ atEnd: () => false },
			{ audioKnown: () => false }
		]) {
			const deps = page(answer(4, false), { stepOpen: () => false, heldStep: () => 4, ...over });
			decideAtEnd(deps);
			expect(deps.held).not.toHaveBeenCalled();
			expect(deps.advance).not.toHaveBeenCalled();
		}
	});

	it('says nothing before a held episode once auto-play turned off while the answer was out', () => {
		let enabled = true;
		let open = true;
		const deps = page(answer(4, false), {
			enabled: () => enabled,
			stepOpen: () => open,
			heldStep: () => (open ? null : 4),
			withSteps: vi.fn((act: (s: Steps | undefined) => void) => {
				enabled = false;
				open = false;
				act(answer(4, false));
			})
		});
		decideAtEnd(deps);
		expect(deps.held).not.toHaveBeenCalled();
	});
});

describe('decideAtEnd after the end waited for the settings', () => {
	/** Every callback the promises above have queued, run. */
	const flush = () => new Promise((r) => setTimeout(r, 0));

	it.each([
		['the steps could not be asked', undefined],
		['the answer names no step around the episode', { ...answer(), around: undefined }],
		['the answer gives an open step', answer()]
	])(
		'with Next turned off during the wait, neither steps nor says anything when %s',
		async (_case, steps) => {
			let land!: (came: 'in') => void;
			const read = new Promise<'in'>((r) => (land = r));
			let settled = false;
			const wait = createAutoPlayWait({ wait: () => (settled ? null : read), busy: () => {} });
			let nextOpen = true;
			const deps = page(steps, { stepOpen: () => nextOpen });
			wait.end(() => decideAtEnd(deps));
			// A switch the viewer started, or a step that shut, while the
			// end waited.
			nextOpen = false;
			settled = true;
			land('in');
			await flush();
			expect(deps.advance).not.toHaveBeenCalled();
			expect(deps.unchecked).not.toHaveBeenCalled();
			expect(deps.held).not.toHaveBeenCalled();
		}
	);

	it('at an end Next stood shut at before a held episode, says so once the settings are in, and not with auto-play turned off meanwhile', async () => {
		for (const turnedOff of [false, true]) {
			let land!: (came: 'in') => void;
			const read = new Promise<'in'>((r) => (land = r));
			let settled = false;
			const wait = createAutoPlayWait({ wait: () => (settled ? null : read), busy: () => {} });
			let enabled = true;
			const deps = page(answer(4, false), {
				enabled: () => enabled,
				stepOpen: () => false,
				heldStep: () => 4
			});
			wait.end(() => decideAtEnd(deps));
			expect(deps.held).not.toHaveBeenCalled();
			enabled = !turnedOff;
			settled = true;
			land('in');
			await flush();
			if (turnedOff) expect(deps.held).not.toHaveBeenCalled();
			else expect(deps.held).toHaveBeenCalledExactlyOnceWith(4);
			expect(deps.withSteps).not.toHaveBeenCalled();
		}
	});
});
