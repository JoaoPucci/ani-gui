// The bearer a tracker write's try sends with (`try-bearer.ts`): the
// lookup made as the write is made, and the read each try makes.

import { describe, expect, it } from 'vitest';

import { bearerNow, firstBearer, NoBearerError } from './try-bearer';
import { SupersededError, type WriteField } from './save-when-allowed';

describe('firstBearer', () => {
	it('is what the lookup answers', async () => {
		expect(await firstBearer({ bearerFor: () => 'tok' }, 'mal')).toBe('tok');
		expect(await firstBearer({ bearerFor: async () => null }, 'mal')).toBeNull();
	});

	it('answers none for a lookup that fails, for the try to read again', async () => {
		const failing = { bearerFor: () => Promise.reject(new Error('keyring')) };
		expect(await firstBearer(failing, 'mal')).toBeNull();
	});

	it('answers none for a lookup that throws as it is asked', async () => {
		const throwing = {
			bearerFor: (): string => {
				throw new Error('keyring');
			}
		};
		expect(await firstBearer(throwing, 'mal')).toBeNull();
	});
});

describe('bearerNow', () => {
	const held = (left: readonly WriteField[]) => ({ left: () => left });

	it('is the bearer the account holds now, else the fallback', async () => {
		expect(
			await bearerNow({ bearerFor: () => 'tok-now' }, 'mal', 'tok-last', held(['progress']))
		).toBe('tok-now');
		expect(await bearerNow({ bearerFor: () => null }, 'mal', 'tok-last', held(['progress']))).toBe(
			'tok-last'
		);
	});

	it('ends a try with neither superseded when nothing of the write is left', async () => {
		await expect(
			bearerNow({ bearerFor: () => null }, 'mal', null, held([]))
		).rejects.toBeInstanceOf(SupersededError);
	});

	it('ends a try with neither in NoBearerError while the write still has fields', async () => {
		await expect(
			bearerNow({ bearerFor: () => null }, 'mal', null, held(['progress']))
		).rejects.toBeInstanceOf(NoBearerError);
	});
});
