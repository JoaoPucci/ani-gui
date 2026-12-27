// A watch the history did not take: which failures are tried again, and
// what the log says of each.

import { describe, expect, it } from 'vitest';

import { FINAL_WATCH_KEYS, retriesWatch, watchFailure } from './watch-retry';

const answered = (key: string) => ({ kind: 'any', key });

describe('retriesWatch', () => {
	it('tries again a write the history refused, or a resolution it could not read', () => {
		expect(retriesWatch(answered('error.io.generic'))).toBe(true);
		expect(retriesWatch(answered('error.cache.generic'))).toBe(true);
	});

	it('tries again a request the backend never answered', () => {
		expect(retriesWatch(new TypeError('Failed to fetch'))).toBe(true);
	});

	it('tries again an answer with no error key', () => {
		expect(retriesWatch({ kind: 'http', status: 502 })).toBe(true);
	});

	it('says at once that a play the backend has no record of was not saved', () => {
		expect(retriesWatch(answered('error.play.not_on_record'))).toBe(false);
	});

	it('does not send again a body the router refused, which it refuses the same way again', () => {
		for (const status of [400, 413, 415, 422]) {
			expect(retriesWatch({ kind: 'http', status })).toBe(false);
		}
	});

	it('tries again an answer with no key that says the request was not taken this time', () => {
		for (const status of [408, 425, 429, 500, 503]) {
			expect(retriesWatch({ kind: 'http', status })).toBe(true);
		}
	});

	it('names exactly the one final key', () => {
		expect([...FINAL_WATCH_KEYS]).toEqual(['error.play.not_on_record']);
	});
});

describe('watchFailure', () => {
	it('says something of a failure that cannot be made a string, rather than throwing', () => {
		expect(watchFailure({ toString: {} })).toBe('[object Object]');
		expect(watchFailure(Object.create(null))).toBe('[object Object]');
	});

	it("names the backend's error key when it answered", () => {
		expect(watchFailure(answered('error.io.generic'))).toBe('error.io.generic');
	});

	it('names the HTTP status of an answer with no key', () => {
		expect(watchFailure({ kind: 'http', status: 502 })).toBe('HTTP 502');
	});

	it('names the error thrown when the backend did not answer', () => {
		expect(watchFailure(new TypeError('Failed to fetch'))).toBe('TypeError: Failed to fetch');
	});

	it('says what anything else is', () => {
		expect(watchFailure(undefined)).toBe('undefined');
		expect(watchFailure('cut')).toBe('cut');
	});
});
