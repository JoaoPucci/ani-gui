// What counts as a tracker write whose connection dropped, read from the
// errors the account api rejects with. The keys are the backend's own
// (`backend/error-keys.json`, held to `AniError`'s variants by `cargo
// test`), so a renamed key fails here rather than leaving every drop
// reported as a refusal.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

import { DROP_RETRY_GAPS_S, NOT_REACHED_KEYS, isConnectionDrop } from './connection-drop';
import { AccountApiError } from './api';

const BACKEND_KEYS: string[] = JSON.parse(
	readFileSync(new URL('../../../../backend/error-keys.json', import.meta.url), 'utf-8')
);

/** The backend's answer: `status` and the envelope naming `key`. */
const answered = (status: number, key: string, extra: Record<string, unknown> = {}) =>
	new AccountApiError(status, JSON.stringify({ kind: 'x', key, ...extra }));

describe('isConnectionDrop', () => {
	it('is a tracker the backend could not reach', () => {
		// AniList or MyAnimeList cut off mid-request: no connection, a reset,
		// a timeout — each a reqwest error, `AniError::Network`.
		expect(isConnectionDrop(answered(503, 'error.network.unreachable'))).toBe(true);
	});

	it("is the backend's other keys for a host it could not reach", () => {
		expect(isConnectionDrop(answered(503, 'error.network.dns_failed', { host: 'x' }))).toBe(true);
		expect(isConnectionDrop(answered(504, 'error.scraper.timeout'))).toBe(true);
	});

	it('is a request that threw before any answer came', () => {
		// What fetch rejects with when the local backend could not be reached.
		expect(isConnectionDrop(new TypeError('Failed to fetch'))).toBe(true);
	});

	it('is not a write the tracker answered', () => {
		// Refused for good, as validation, or for its bearer — said at once,
		// or handed to the sign-in.
		expect(isConnectionDrop(answered(422, 'error.account.tracker_rejected', { status: 404 }))).toBe(
			false
		);
		expect(isConnectionDrop(answered(400, 'error.request.invalid_body'))).toBe(false);
		expect(isConnectionDrop(answered(401, 'error.stream.invalid_token'))).toBe(false);
		// Held back: the rate limit's own wait covers it.
		expect(
			isConnectionDrop(answered(429, 'error.network.rate_limited', { retry_after_secs: 5 }))
		).toBe(false);
		// Reached, and failing on its side.
		expect(isConnectionDrop(answered(502, 'error.network.upstream', { status: 500 }))).toBe(false);
	});

	it('is not an answer whose body names no key', () => {
		expect(isConnectionDrop(new AccountApiError(503, ''))).toBe(false);
		expect(isConnectionDrop(new AccountApiError(503, '<html>'))).toBe(false);
		expect(isConnectionDrop(new AccountApiError(503, '{"key":7}'))).toBe(false);
	});

	it('is not a request the page called off, nor any other error', () => {
		expect(isConnectionDrop(new DOMException('aborted', 'AbortError'))).toBe(false);
		expect(isConnectionDrop(new Error('ani-gui apiBase is not configured'))).toBe(false);
		expect(isConnectionDrop(null)).toBe(false);
		expect(isConnectionDrop(undefined)).toBe(false);
		expect(isConnectionDrop('Failed to fetch')).toBe(false);
	});

	it('reads an error of the same shape from another module the same way', () => {
		// A mocked api module's error: a status and a body, not the class.
		const shaped = Object.assign(new Error('x'), {
			status: 503,
			detail: JSON.stringify({ key: 'error.network.unreachable' })
		});
		expect(isConnectionDrop(shaped)).toBe(true);
	});

	it('names only keys the backend has', () => {
		for (const key of NOT_REACHED_KEYS) expect(BACKEND_KEYS).toContain(key);
	});
});

describe('the retry schedule', () => {
	it('is five more tries over a minute, each gap longer than the one before', () => {
		expect(DROP_RETRY_GAPS_S).toHaveLength(5);
		expect(DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0)).toBe(60);
		for (let i = 1; i < DROP_RETRY_GAPS_S.length; i += 1) {
			expect(DROP_RETRY_GAPS_S[i]).toBeGreaterThan(DROP_RETRY_GAPS_S[i - 1]);
		}
		expect(DROP_RETRY_GAPS_S[0]).toBeGreaterThan(0);
	});
});
