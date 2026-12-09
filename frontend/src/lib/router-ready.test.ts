import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { markRouterReady, ROUTER_READY_ATTRIBUTE } from './router-ready';

function fakeRoot() {
	const attributes = new Map<string, string>();
	return { attributes, setAttribute: (name: string, value: string) => attributes.set(name, value) };
}

describe('markRouterReady', () => {
	it('marks the document after the first navigation, in a task of its own', () => {
		const root = fakeRoot();
		const tasks: Array<() => void> = [];
		markRouterReady('enter', root, (fn) => tasks.push(fn));
		// Not yet: the router starts in the microtasks after this callback.
		expect(root.attributes.has(ROUTER_READY_ATTRIBUTE)).toBe(false);
		expect(tasks).toHaveLength(1);
		tasks.shift()?.();
		expect(root.attributes.get(ROUTER_READY_ATTRIBUTE)).toBe('');
	});

	it('queues the mark behind the microtasks in flight by default', async () => {
		const root = fakeRoot();
		let microtaskRan = false;
		markRouterReady('enter', root);
		queueMicrotask(() => {
			microtaskRan = true;
			// The router's start would run here: the mark is not set yet.
			expect(root.attributes.has(ROUTER_READY_ATTRIBUTE)).toBe(false);
		});
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(microtaskRan).toBe(true);
		expect(root.attributes.has(ROUTER_READY_ATTRIBUTE)).toBe(true);
	});

	it('leaves the document alone for every navigation but the first', () => {
		fc.assert(
			fc.property(
				fc.string().filter((type) => type !== 'enter'),
				(type) => {
					const root = fakeRoot();
					const tasks: Array<() => void> = [];
					markRouterReady(type, root, (fn) => tasks.push(fn));
					expect(tasks).toHaveLength(0);
					expect(root.attributes.size).toBe(0);
				}
			)
		);
	});

	it('does nothing without a document', () => {
		const tasks: Array<() => void> = [];
		markRouterReady('enter', null, (fn) => tasks.push(fn));
		expect(tasks).toHaveLength(0);
	});
});
