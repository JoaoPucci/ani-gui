import { describe, expect, it, vi } from 'vitest';
import { knownNow } from './guess-known';

describe('knownNow', () => {
	it("asks with the card's row and the show the session streams, and is settled only when told so", async () => {
		const query = vi.fn(async () => ({ state: 'settled' as const }));
		await expect(
			knownNow({ guessRow: 'listing:show-1', guessId: '2', shownId: '1' }, query)
		).resolves.toBe(true);
		expect(query).toHaveBeenCalledExactlyOnceWith({ guess_row: 'listing:show-1', kitsu_id: '1' });
		await expect(
			knownNow({ guessRow: 'listing:show-1', guessId: '2' }, async () => ({ state: 'ask' }))
		).resolves.toBe(false);
	});

	it('names the guess when the session streams no show apart from it', async () => {
		const query = vi.fn(async () => ({ state: 'ask' as const }));
		await knownNow({ guessRow: 'listing:show-1', guessId: '2' }, query);
		expect(query).toHaveBeenCalledExactlyOnceWith({ guess_row: 'listing:show-1', kitsu_id: '2' });
	});

	it('asks nothing for a session that names no row or show, and is false when the ask fails', async () => {
		const query = vi.fn(async () => ({ state: 'settled' as const }));
		await expect(knownNow({ guessId: '2' }, query)).resolves.toBe(false);
		await expect(knownNow({ guessRow: 'listing:show-1' }, query)).resolves.toBe(false);
		expect(query).not.toHaveBeenCalled();
		await expect(
			knownNow({ guessRow: 'listing:show-1', guessId: '2' }, () => Promise.reject(new Error('x')))
		).resolves.toBe(false);
	});
});
