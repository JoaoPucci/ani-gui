// Which trackers a save fans out to, and the bearer it starts with
// (`write-targets.ts`): every connected one, and one in the middle of a
// change that began from a user.

import { afterEach, describe, expect, it } from 'vitest';

import { listWriteTargets, writeBearer, writeTargets } from './write-targets';
import { editorFlights } from './editor-flights.svelte';
import type { Flight } from './editor-flight';
import { accountStore } from './store.svelte';
import { __resetInFlightRefreshes } from './fresh-bearer';
import type { PersistedAccount } from './types';

const as = (user_id: string): PersistedAccount => ({
	access_token: `tok-${user_id}`,
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

afterEach(() => {
	for (const p of ['anilist', 'mal', 'inhouse'] as const) accountStore.setDisconnected(p);
	__resetInFlightRefreshes();
});

describe('writeTargets', () => {
	it('is every connected tracker, in the store order', () => {
		accountStore.setConnected('mal', as('m1'));
		accountStore.setConnected('anilist', as('u1'));
		expect(writeTargets()).toEqual(['anilist', 'mal']);
	});

	it('takes in a tracker signing in again over an expired or failed sign-in', () => {
		accountStore.setExpired('anilist', as('u1'));
		expect(writeTargets(), 'expired, no sign-in under way').toEqual([]);
		accountStore.setConnecting('anilist');
		expect(writeTargets()).toEqual(['anilist']);
		accountStore.setError('mal', 'failed');
		accountStore.setConnecting('mal');
		expect(writeTargets(), 'a failed state with no account to begin from').toEqual(['anilist']);
	});

	it('leaves out a first Connect, and a tracker whose change has resolved to none', () => {
		accountStore.setConnecting('anilist');
		expect(writeTargets()).toEqual([]);
		accountStore.setConnected('mal', as('m1'));
		accountStore.beginAccountChange('mal');
		expect(writeTargets(), 'a disconnect under way').toEqual(['mal']);
		accountStore.setDisconnected('mal');
		expect(writeTargets()).toEqual([]);
	});
});

describe('writeBearer', () => {
	it("is the connected account's bearer, and the one a change began from while it is under way", async () => {
		accountStore.setConnected('anilist', as('u1'));
		expect(await writeBearer('anilist')).toBe('tok-u1');
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnecting('anilist');
		expect(await writeBearer('anilist')).toBe('tok-u1');
		accountStore.setDisconnected('anilist');
		expect(await writeBearer('anilist')).toBeNull();
	});

	// The lookup answers none for a sign-in under way. One that settles
	// before that answer is read leaves no change to wait on and no
	// origin to fall back to: the bearer is the one it settled on.
	it('is the bearer a sign-in settled on while it was being looked up', async () => {
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnecting('anilist');
		const bearer = writeBearer('anilist');
		accountStore.setConnected('anilist', { ...as('u1'), access_token: 'tok-u1-new' });
		expect(await bearer).toBe('tok-u1-new');
	});

	it('is none when the change it waited on settled on no account during the lookup', async () => {
		accountStore.setConnected('anilist', as('u1'));
		accountStore.beginAccountChange('anilist');
		accountStore.setConnecting('anilist');
		const bearer = writeBearer('anilist');
		accountStore.setDisconnected('anilist');
		expect(await bearer).toBeNull();
	});

	it('is none for a first Connect', async () => {
		accountStore.setConnecting('anilist');
		expect(await writeBearer('anilist')).toBeNull();
	});
});

describe('listWriteTargets', () => {
	it('lists a tracker signing in again under the user it had, beside the connected ones', () => {
		accountStore.setConnected('mal', as('m1'));
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnecting('anilist');
		expect(listWriteTargets()).toEqual({ anilist: { user: 'u1' }, mal: { user: 'm1' } });
	});

	it("keeps a show's editor locked on a save made during a sign-in, whatever the other tracker does", () => {
		accountStore.setConnected('mal', as('m1'));
		accountStore.setExpired('anilist', as('u1'));
		accountStore.setConnecting('anilist');
		const flight: Flight = { kind: 'saving', owner: Symbol('editor'), listed: listWriteTargets() };
		editorFlights.begin('900', flight);
		try {
			accountStore.setConnected('mal', as('m2'));
			expect(editorFlights.locking('900'), 'MAL signed in as someone else').toBe(flight);
			accountStore.setDisconnected('mal');
			expect(editorFlights.locking('900'), 'MAL disconnected').toBe(flight);
			accountStore.setConnected('anilist', as('u1'));
			expect(editorFlights.locking('900'), 'the sign-in ended on the same user').toBe(flight);
			accountStore.setConnected('anilist', as('u2'));
			expect(editorFlights.locking('900'), 'AniList signed in as someone else').toBeNull();
		} finally {
			editorFlights.end('900', flight);
		}
	});
});
