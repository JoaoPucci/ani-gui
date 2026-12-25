import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { NOT_REACHED_KEYS, isConnectionDrop } from './connection-drop';

/** An error of the shape the account api rejects with. */
const shaped = (status: number, detail: string) =>
	Object.assign(new Error('x'), { status, detail });

describe('isConnectionDrop, by property', () => {
	it('is a drop for any answer naming a not-reached key, whatever else it carries', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 100, max: 599 }),
				fc.constantFrom(...NOT_REACHED_KEYS),
				fc.dictionary(fc.string(), fc.jsonValue()),
				(status, key, extra) => {
					expect(isConnectionDrop(shaped(status, JSON.stringify({ ...extra, key })))).toBe(true);
				}
			)
		);
	});

	it('is never a drop for an answer naming any other key', () => {
		fc.assert(
			fc.property(fc.integer({ min: 100, max: 599 }), fc.string(), (status, key) => {
				fc.pre(!NOT_REACHED_KEYS.has(key));
				expect(isConnectionDrop(shaped(status, JSON.stringify({ key })))).toBe(false);
			})
		);
	});

	it('is never a drop for an answer whose body is not the envelope', () => {
		fc.assert(
			fc.property(fc.integer({ min: 100, max: 599 }), fc.string(), (status, body) => {
				let key: unknown;
				try {
					key = JSON.parse(body)?.key;
				} catch {
					key = undefined;
				}
				fc.pre(!(typeof key === 'string' && NOT_REACHED_KEYS.has(key)));
				expect(isConnectionDrop(shaped(status, body))).toBe(false);
			})
		);
	});

	it('is never a drop for anything that is neither an answer nor a TypeError', () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				fc.pre(!(value instanceof TypeError));
				fc.pre(
					!(
						typeof value === 'object' &&
						value !== null &&
						typeof (value as { status?: unknown }).status === 'number'
					)
				);
				expect(isConnectionDrop(value)).toBe(false);
			})
		);
	});

	it('is always a drop for a TypeError thrown before any answer', () => {
		fc.assert(
			fc.property(fc.string(), (message) => {
				expect(isConnectionDrop(new TypeError(message))).toBe(true);
			})
		);
	});
});
