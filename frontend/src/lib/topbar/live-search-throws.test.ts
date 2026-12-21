// The topbar's live search runs from a timer nobody holds. A step that
// throws (handing the dropdown its view) is logged once, nothing
// rejects, and the dropdown is not left reading.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { createLiveSearch, type LiveSearchDeps } from './live-search';

afterEach(() => vi.restoreAllMocks());

function harness(over: Partial<LiveSearchDeps> = {}) {
	const timers: (() => void)[] = [];
	const live = createLiveSearch({
		search: async () => [{ id: '1' } as KitsuAnimeRef],
		filter: async (hits) => hits,
		currentQuery: () => 'cowboy',
		changed: () => {},
		debounceMs: 250,
		minChars: 2,
		maxHits: 5,
		schedule: (run) => timers.push(run),
		cancel: () => {},
		...over
	});
	return { live, fire: () => timers.splice(0).forEach((t) => t()) };
}
const drain = async () => {
	for (let i = 0; i < 20; i++) await Promise.resolve();
	await new Promise((r) => setTimeout(r, 0));
};

describe('a live search whose step throws', () => {
	it('stops reading, logged once, when showing a failed search throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			const thrown = new Error('showing the failure threw');
			const h = harness({
				search: async () => {
					throw new Error('the search failed');
				},
				changed: (v) => {
					if (v.error && v.busy) throw thrown;
				}
			});
			h.live.schedule('cowboy');
			h.fire();
			await drain();
			expect(h.live.view.busy).toBe(false);
			expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			expect(escaped).toEqual([]);
		} finally {
			process.off('unhandledRejection', note);
		}
	});

	it('never rejects and never stays reading, whichever hand-off throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(fc.nat({ max: 4 }), fc.boolean(), async (at, fails) => {
				const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
				const escaped: unknown[] = [];
				const note = (e: unknown) => escaped.push(e);
				process.on('unhandledRejection', note);
				try {
					let calls = 0;
					const h = harness({
						...(fails
							? {
									search: async () => {
										throw new Error('the search failed');
									}
								}
							: {}),
						changed: () => {
							if (calls++ === at) throw new Error('changed threw');
						}
					});
					h.live.schedule('cowboy');
					h.fire();
					await drain();
					expect(h.live.view.busy).toBe(false);
					expect(escaped).toEqual([]);
				} finally {
					process.off('unhandledRejection', note);
					logged.mockRestore();
				}
			}),
			{ numRuns: 30 }
		);
	});
});
