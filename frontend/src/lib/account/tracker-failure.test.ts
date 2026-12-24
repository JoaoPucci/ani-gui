import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

const { bearerRefusedFor } = vi.hoisted(() => ({
	bearerRefusedFor: vi.fn<(provider: string, bearer: string) => Promise<void>>(async () => {})
}));
vi.mock('./fresh-bearer', () => ({ bearerRefusedFor }));

import { trackerCallFailed } from './tracker-failure';
import { AccountApiError } from './api';

const refusedBearer = () =>
	new AccountApiError(401, '{"kind":"invalid_token","key":"error.stream.invalid_token"}');

let warn: MockInstance<typeof console.warn>;
beforeEach(() => {
	bearerRefusedFor.mockReset();
	bearerRefusedFor.mockResolvedValue(undefined);
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const lines = () => warn.mock.calls.map((args) => args.map(String).join(' '));

describe('trackerCallFailed', () => {
	it('says in the log which call failed, on which tracker, and why — never the bearer', async () => {
		await trackerCallFailed(
			'anilist',
			'list save',
			new AccountApiError(422, '{"key":"error.account.tracker_rejected"}'),
			'tok-secret'
		);
		expect(lines()).toEqual([
			'account: list save on anilist failed: HTTP 422 error.account.tracker_rejected'
		]);
		expect(bearerRefusedFor).not.toHaveBeenCalled();
	});

	it('hands a refused bearer to the sign-in, with the bearer the call was sent with', async () => {
		await trackerCallFailed('anilist', 'progress write', refusedBearer(), 'tok-sent');
		expect(bearerRefusedFor).toHaveBeenCalledWith('anilist', 'tok-sent');
		expect(lines()).toHaveLength(1);
		expect(lines()[0]).not.toContain('tok-sent');
	});

	it('settles when the sign-in cannot take the refusal either', async () => {
		bearerRefusedFor.mockRejectedValue(new Error('persist failed'));
		await expect(
			trackerCallFailed('mal', 'entry read', refusedBearer(), 'tok')
		).resolves.toBeUndefined();
	});

	it('says nothing of a call the page itself called off', async () => {
		await trackerCallFailed(
			'anilist',
			'entry read',
			new DOMException('aborted', 'AbortError'),
			'tok'
		);
		expect(lines()).toEqual([]);
		expect(bearerRefusedFor).not.toHaveBeenCalled();
	});
});
