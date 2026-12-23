// What a page's readers of the steps book see once the backend says
// what the sources keep changed, with the video sources on: the book
// asks its question again, and nothing acts on the old answer
// meanwhile. Here, against Svelte's own runtime, the reactive half: a
// reader that read nothing while the answer was asked again picks up
// the answer once it lands, even one alike to the one before, and a
// reader that did not run in between does not run again for an answer
// alike. The unit tier compiles for the server, where no effect runs,
// so this lives with the tier that mounts the pages.

import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { StepsBook } from '../../src/lib/availability/steps-book.svelte';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import type { Steps, StepsAsk } from '../../src/lib/availability/steps';
import { fakeSteps } from '../../src/test/steps-fake';

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
const w = window as unknown as FlagsBridge;
const bridge = w.aniGui;
let said = 0;

/** A backend response saying its count of changes moved once, in a
 *  window launched with the video sources on. */
function changed() {
	w.aniGui = { ...bridge, flags: { ...bridge?.flags, video_sources: true } };
	factsSeen(`readers-${++said}`);
}

afterEach(() => {
	w.aniGui = bridge;
});

describe("a steps book's readers, once the backend says what the sources keep changed", () => {
	const playing: StepsAsk = { cap: 12, playing: 3 };

	it('reads the answer asked again once it lands, alike to the one before, after reading none meanwhile', async () => {
		// The count the backend said first: where the renderer starts.
		factsSeen(`readers-${++said}`);
		const ask = vi.fn((a: StepsAsk[]) => Promise.resolve<Steps[]>(fakeSteps(a)));
		const book = new StepsBook(ask);
		book.update({ player: playing });
		await book.settled();
		const other = $state({ n: 0 });
		let seen: number | undefined;
		let quiet = 0;
		const stop = $effect.root(() => {
			// A reader that also reads something else of the page, which
			// changes while the answer is asked again.
			$effect(() => {
				void other.n;
				seen = book.now('player')?.around?.previous.episode;
			});
			// One that reads the answer alone.
			$effect(() => {
				void book.now('player');
				quiet += 1;
			});
		});
		try {
			flushSync();
			expect(seen).toBe(2);
			expect(quiet).toBe(1);
			changed();
			other.n += 1;
			flushSync();
			// Asked again: nothing to act on meanwhile.
			expect(seen).toBeUndefined();
			await book.settled();
			flushSync();
			expect(seen).toBe(2);
			// Alike to the one before: the reader that read it did not
			// run again for nothing.
			expect(quiet).toBe(1);
			expect(ask).toHaveBeenCalledTimes(2);
		} finally {
			stop();
			book.end();
		}
	});
});
