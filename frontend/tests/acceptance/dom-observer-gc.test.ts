// The acceptance tier's DOM keeps a MutationObserver reporting after a
// garbage collection.
//
// Several acceptance cases record what the page drew over time through
// a MutationObserver and assert on that record (detail-lookup-bound's
// "Play names nothing but episode 11", among others). happy-dom before
// 20.11.2 held each observer's per-target callback through a WeakRef
// alone, so a collection that ran while a case was waiting dropped it,
// and the observer reported nothing from then on. In a full run, where
// collections are frequent, such a record could come back empty and
// the case fail, and a case asserting that something never appeared
// could pass without having watched.

import { describe, it, expect } from 'vitest';
import v8 from 'node:v8';
import vm from 'node:vm';

/** A full garbage collection, on demand. */
function collect(): void {
	v8.setFlagsFromString('--expose-gc');
	const gc = vm.runInNewContext('gc') as () => void;
	gc();
}

/** Let the current job end, so nothing it touched is kept alive for it. */
const nextTask = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a MutationObserver in the acceptance DOM', () => {
	it('still reports a change made after a garbage collection', async () => {
		const target = document.createElement('div');
		document.body.append(target);
		const seen: string[] = [];
		const observer = new MutationObserver(() => seen.push(target.textContent ?? ''));
		observer.observe(target, { subtree: true, childList: true, characterData: true });
		await nextTask();
		collect();
		await nextTask();
		target.textContent = 'after the collection';
		await nextTask();
		observer.disconnect();
		target.remove();
		expect(seen).toEqual(['after the collection']);
	});
});
