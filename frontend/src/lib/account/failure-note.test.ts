import { describe, expect, it } from 'vitest';
import { failureNote } from './failure-note';

describe('failureNote', () => {
	it('names the status and the error key of a backend refusal', () => {
		const error = Object.assign(new Error('account api 401'), {
			status: 401,
			detail: '{"kind":"invalid_token","key":"error.stream.invalid_token"}'
		});
		expect(failureNote('anilist', error)).toBe(
			'account: the progress write to anilist could not be saved: HTTP 401 error.stream.invalid_token'
		);
	});

	it('says so when the refusal names no error key', () => {
		const error = Object.assign(new Error('account api 502'), { status: 502, detail: '' });
		expect(failureNote('mal', error)).toContain('HTTP 502 (no error key)');
	});

	it('keeps nothing of a body but its error key', () => {
		const error = Object.assign(new Error('account api 422'), {
			status: 422,
			detail: '{"key":"error.account.tracker_rejected","extra":"tok-secret"}'
		});
		expect(failureNote('anilist', error)).not.toContain('tok-secret');
	});

	it('names an error thrown before the backend answered', () => {
		expect(failureNote('mal', new TypeError('Failed to fetch'))).toContain(
			'TypeError: Failed to fetch'
		);
	});

	it('names a rejection that is not an error at all', () => {
		expect(failureNote('anilist', undefined)).toContain('could not be saved: undefined');
	});
});
