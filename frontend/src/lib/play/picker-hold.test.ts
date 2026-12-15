import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { pickerHeld } from './picker-hold';

describe('pickerHeld', () => {
	const place = { episode: 2, seconds: 60 };

	it('is the place the picker opened at, while it is open on the file it opened in', () => {
		expect(pickerHeld({ open: true, place, openedIn: '7158#1', file: '7158#1' })).toBe(place);
	});

	it('is none once the file on screen is another, as after a step under the picker or a move back to a file that holds the same episode', () => {
		expect(pickerHeld({ open: true, place, openedIn: '7158#1', file: '7158#3' })).toBeNull();
		expect(pickerHeld({ open: true, place, openedIn: '7158#2', file: '7158#1' })).toBeNull();
	});

	it('is none while the picker is closed', () => {
		expect(pickerHeld({ open: false, place, openedIn: '7158#1', file: '7158#1' })).toBeNull();
	});

	it('holds the place exactly when the picker is open on the file it opened in', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.record({ episode: fc.integer({ min: 1, max: 200 }), seconds: fc.nat() }), {
					nil: null
				}),
				fc.integer({ min: 1, max: 5 }),
				fc.integer({ min: 1, max: 5 }),
				(open, held, opened, now) => {
					const at = pickerHeld({ open, place: held, openedIn: `s#${opened}`, file: `s#${now}` });
					expect(at).toBe(open && opened === now ? held : null);
				}
			)
		);
	});
});
