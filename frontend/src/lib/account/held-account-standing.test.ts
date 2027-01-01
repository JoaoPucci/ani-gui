import { afterEach, describe, expect, it } from 'vitest';

import { accountStanding, editorStanding } from './held-account';
import { accountStore } from './store.svelte';

const account = (user_id: string) => ({
	access_token: 't',
	refresh_token: null,
	expires_at_epoch_s: 4_000_000_000,
	user_id,
	username: 'u',
	avatar_url: null
});

afterEach(() => {
	accountStore.setDisconnected('anilist');
});

describe('accountStanding', () => {
	it('is same for the listed user, other for another, gone without an account to compare', () => {
		accountStore.setConnected('anilist', account('u1'));
		expect(accountStanding('anilist', { user: 'u1' })).toBe('same');
		expect(accountStanding('anilist', { user: 'u0' })).toBe('other');
		expect(accountStanding('anilist', { user: null })).toBe('gone');
		accountStore.setDisconnected('anilist');
		expect(accountStanding('anilist', { user: 'u1' })).toBe('gone');
	});
});

describe('editorStanding', () => {
	it('is changing during a sign-in or an account change, for a tracker listed under a user', () => {
		accountStore.setConnected('anilist', account('u1'));
		accountStore.beginAccountChange('anilist');
		expect(editorStanding('anilist', { user: 'u1' })).toBe('changing');
		accountStore.setConnecting('anilist');
		expect(editorStanding('anilist', { user: 'u1' })).toBe('changing');
		expect(editorStanding('anilist', { user: null }), 'listed under no user').toBe('gone');
	});

	it('is accountStanding once the change has settled', () => {
		accountStore.setConnected('anilist', account('u2'));
		expect(editorStanding('anilist', { user: 'u1' })).toBe('other');
		expect(editorStanding('anilist', { user: 'u2' })).toBe('same');
	});
});
