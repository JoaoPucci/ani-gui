// Home's Continue Watching starts each show's schedule read with
// `void`. A step that throws (the read as it starts, the change
// handed to the cards) is logged once, nothing rejects, and the
// show's cards are not left held.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AiringStatus } from '$lib/api';
import { createContinueAiring, type ContinueAiringDeps } from './continue-airing.svelte';

afterEach(() => vi.restoreAllMocks());

const FIVE_OUT: AiringStatus = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
const show = { id: 'k1', status: 'current' };

function book(over: Partial<ContinueAiringDeps>) {
	return createContinueAiring({
		read: async () => FIVE_OUT,
		onChange: () => {},
		now: () => Date.parse('2026-12-17T12:00:00Z'),
		memory: new Map(),
		floorMemory: new Map(),
		schedule: () => {},
		...over
	});
}
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("a show's schedule read whose step throws", () => {
	for (const [name, over] of [
		[
			'the read, as it starts',
			{
				read: () => {
					throw new Error('the read threw');
				}
			}
		],
		[
			'telling the cards it landed',
			{
				onChange: () => {
					throw new Error('the change threw');
				}
			}
		],
		[
			'telling the cards it failed',
			{
				read: () => Promise.reject(new Error('down')),
				onChange: () => {
					throw new Error('the change threw');
				}
			}
		]
	] as const) {
		it(`releases the cards, logged once, when ${name} throws`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				const airing = book(over as Partial<ContinueAiringDeps>);
				expect(() => airing.want(show)).not.toThrow();
				await expect(airing.settled(show)).resolves.toBeTypeOf('function');
				await settle();
				expect(airing.held(show)).toBe(false);
				expect(logged).toHaveBeenCalledTimes(1);
				expect(escaped).toEqual([]);
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	}
});
