import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { FINAL_WATCH_KEYS, retriesWatch, watchFailure } from './watch-retry';

describe('retriesWatch, by property', () => {
	it('tries again every answer whose key is not a final one, whatever else it carries', () => {
		fc.assert(
			fc.property(fc.string(), fc.dictionary(fc.string(), fc.jsonValue()), (key, extra) => {
				fc.pre(!FINAL_WATCH_KEYS.has(key));
				expect(retriesWatch({ ...extra, key })).toBe(true);
			})
		);
	});

	it('never tries again an answer with a final key, whatever else it carries', () => {
		fc.assert(
			fc.property(
				fc.constantFrom(...FINAL_WATCH_KEYS),
				fc.dictionary(fc.string(), fc.jsonValue()),
				(key, extra) => {
					expect(retriesWatch({ ...extra, key })).toBe(false);
				}
			)
		);
	});

	it('never tries again a keyless answer refused with a 4xx that is not transient', () => {
		fc.assert(
			fc.property(fc.integer({ min: 400, max: 499 }), (status) => {
				fc.pre(![408, 425, 429].includes(status));
				expect(retriesWatch({ kind: 'http', status })).toBe(false);
			})
		);
	});

	it('tries again anything with neither a key nor a status', () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const shaped =
					value !== null && typeof value === 'object'
						? (value as { key?: unknown; status?: unknown })
						: {};
				fc.pre(typeof shaped.key !== 'string' && typeof shaped.status !== 'number');
				expect(retriesWatch(value)).toBe(true);
			})
		);
	});
});

describe('watchFailure, by property', () => {
	it('is the key, and only the key, of any answer that names one', () => {
		fc.assert(
			fc.property(fc.string(), fc.string(), (key, title) => {
				expect(watchFailure({ key, title, episode: 5 })).toBe(key);
			})
		);
	});

	it('never throws, and always says something', () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				expect(typeof watchFailure(value)).toBe('string');
			})
		);
	});
});
