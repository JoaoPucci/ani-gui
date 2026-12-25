// The player starts "Yes" with `void`. A save that fails says so in a
// notice; a notice that throws is logged once and nothing rejects.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import {
	InPlaceLinkSession,
	__resetHiddenRowsForTests,
	type InPlaceLinkDeps
} from './in-place-link.svelte';
import { ruleDeps } from '../../test/link-rules-fake';

afterEach(() => {
	__resetHiddenRowsForTests();
	vi.restoreAllMocks();
});

const GUESS = { id: '7158', canonical_title: 'JoJo 2012', episode_count: 26 } as KitsuAnimeRef;
const CARD: HistoryEntry = { id: 'listing:jojo-5182', title: 'JoJo', ep_no: '1' };

describe('"Yes" whose failure notice throws', () => {
	it('resolves, is not left busy, and logs the throw once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the notice threw');
		const deps: InPlaceLinkDeps = {
			history: async () => [CARD],
			resolve: async () => ({ match: GUESS, trusted: false }),
			...ruleDeps(async () => [GUESS]),
			link: async () => {
				throw new Error('the save failed');
			},
			notify: () => {
				throw thrown;
			},
			refresh: () => {},
			inPlayer: true
		};
		const s = new InPlaceLinkSession(deps);
		await s.arrive(CARD.id, GUESS.id);
		await expect(s.answerYes()).resolves.toBeUndefined();
		expect(s.busy).toBe(false);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});
});
