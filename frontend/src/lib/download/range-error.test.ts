import fc from 'fast-check';
import { afterEach, describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { getLocale, overwriteGetLocale } from '$lib/paraglide/runtime';
import { inputsInvalid, rangeError, waitsOnCount, type InputsMarked } from './range-error';

const range = (
	startEp: number | null,
	endEp: number | null,
	maxEpisode: number | null,
	rangeMax = 200
) => ({
	mode: 'range' as const,
	startEp,
	endEp,
	rangeMax: maxEpisode ?? rangeMax,
	maxEpisode
});

// The unit tier runs in node, where the runtime's localStorage
// strategy has nothing to read and `setLocale` cannot take effect, so
// the locale case overrides the lookup itself and restores it after.
const originalGetLocale = getLocale;
afterEach(() => {
	overwriteGetLocale(originalGetLocale);
});

describe('rangeError', () => {
	it('checks only Range mode', () => {
		expect(rangeError({ ...range(0, -5, 12), mode: 'this' })).toBeNull();
		expect(rangeError({ ...range(0, -5, 12), mode: 'all' })).toBeNull();
	});

	it('accepts a range inside the known count', () => {
		expect(rangeError(range(1, 12, 12))).toBeNull();
		expect(rangeError(range(3, 3, 12))).toBeNull();
	});

	it('names each way a range can be wrong, through the message catalogue', () => {
		expect(rangeError(range(Number.NaN, 4, 12))).toBe(m.download_range_error_not_a_number());
		expect(rangeError(range(0, 4, 12))).toBe(m.download_range_error_below_one());
		expect(rangeError(range(13, 14, 12))).toBe(
			m.download_range_error_start_over_max({ max: '12' })
		);
		expect(rangeError(range(2, 13, 12))).toBe(m.download_range_error_end_over_max({ max: '12' }));
		expect(rangeError(range(5, 2, 12))).toBe(m.download_range_error_end_before_start());
	});

	it('reads an empty input, which Svelte binds as null, as not a number', () => {
		expect(rangeError(range(null, 4, 12))).toBe(m.download_range_error_not_a_number());
		expect(rangeError(range(1, null, 12))).toBe(m.download_range_error_not_a_number());
	});

	it('names the cap instead of a count when the count is unknown', () => {
		expect(rangeError(range(1, 201, null))).toBe(m.download_range_error_over_cap({ max: '200' }));
		expect(rangeError(range(201, 202, null))).toBe(m.download_range_error_over_cap({ max: '200' }));
	});

	it('follows the locale', () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(rangeError(range(5, 2, 12))).toBe(
			m.download_range_error_end_before_start({}, { locale: 'pt-BR' })
		);
		expect(rangeError(range(5, 2, 12))).not.toBe(
			m.download_range_error_end_before_start({}, { locale: 'en' })
		);
	});
});

describe('waitsOnCount', () => {
	it('is a range past the last episode known, or the fallback cap while none is', () => {
		expect(waitsOnCount(range(3, 15, null, 10))).toBe(true);
		expect(waitsOnCount(range(12, 15, null, 10))).toBe(true);
		expect(waitsOnCount(range(3, 9, null, 10))).toBe(false);
		expect(waitsOnCount({ ...range(3, 15, null, 10), mode: 'all' })).toBe(false);
	});

	it('is no range wrong whatever the count', () => {
		expect(waitsOnCount(range(null, 15, null, 10))).toBe(false);
		expect(waitsOnCount(range(0, 15, null, 10))).toBe(false);
		expect(waitsOnCount(range(15, 12, null, 10))).toBe(false);
	});

	it('is a range past a count that is known, which can still grow', () => {
		expect(waitsOnCount(range(3, 15, 12))).toBe(true);
		expect(waitsOnCount(range(3, 12, 12))).toBe(false);
	});

	it('is a range that is wrong now and that some count makes right', () => {
		const episode = fc.option(fc.integer({ min: -3, max: 40 }), { nil: null });
		fc.assert(
			fc.property(
				episode,
				episode,
				fc.integer({ min: 1, max: 20 }),
				fc.boolean(),
				(start, end, cap, known) => {
					const now = range(start, end, known ? cap : null, cap);
					const rightForSome = rangeError(range(start, end, 40)) === null;
					expect(waitsOnCount(now)).toBe(rangeError(now) !== null && rightForSome);
				}
			)
		);
	});
});

describe('inputsInvalid', () => {
	const marked = (over: Partial<InputsMarked> = {}): InputsMarked => ({
		mode: 'range',
		startEp: 2,
		endEp: 5,
		rangeMax: 12,
		maxEpisode: 12,
		waiting: false,
		none: false,
		...over
	});

	it('marks neither input of a range the show has', () => {
		expect(inputsInvalid(marked())).toEqual({ start: false, end: false });
	});

	it('marks an input empty, not a number, below 1 or past the last episode', () => {
		expect(inputsInvalid(marked({ startEp: null }))).toEqual({ start: true, end: false });
		expect(inputsInvalid(marked({ endEp: null })).end).toBe(true);
		expect(inputsInvalid(marked({ startEp: Number.NaN })).start).toBe(true);
		expect(inputsInvalid(marked({ startEp: 0 })).start).toBe(true);
		expect(inputsInvalid(marked({ endEp: 13 }))).toEqual({ start: false, end: true });
	});

	it('marks an end before its start, and only the end', () => {
		expect(inputsInvalid(marked({ startEp: 6, endEp: 5 }))).toEqual({ start: false, end: true });
		// Within one episode, as the inputs floor them.
		expect(inputsInvalid(marked({ startEp: 5.9, endEp: 5.1 }))).toEqual({
			start: false,
			end: false
		});
	});

	it('marks nothing outside Range, while what the dialog names is checked, or when it starts nothing', () => {
		const wrong = { startEp: null, endEp: 0 };
		expect(inputsInvalid(marked({ ...wrong, mode: 'all' }))).toEqual({ start: false, end: false });
		expect(inputsInvalid(marked({ ...wrong, mode: 'this' }))).toEqual({ start: false, end: false });
		expect(inputsInvalid(marked({ ...wrong, waiting: true }))).toEqual({
			start: false,
			end: false
		});
		expect(inputsInvalid(marked({ ...wrong, none: true }))).toEqual({ start: false, end: false });
	});

	it('marks an input exactly when the range is refused for it (property)', () => {
		const value = fc.option(
			fc.oneof(fc.integer({ min: -3, max: 40 }), fc.double({ min: -3, max: 40, noNaN: false })),
			{ nil: null }
		);
		fc.assert(
			fc.property(
				fc.constantFrom<'this' | 'all' | 'range'>('this', 'all', 'range'),
				value,
				value,
				fc.integer({ min: 1, max: 30 }),
				fc.boolean(),
				fc.boolean(),
				(mode, startEp, endEp, rangeMax, waiting, none) => {
					const input = marked({ mode, startEp, endEp, rangeMax, waiting, none });
					const { start, end } = inputsInvalid(input);
					if (mode !== 'range' || waiting || none) {
						expect(start || end).toBe(false);
						return;
					}
					// A range neither input is marked for is one the dialog takes.
					expect(start || end).toBe(rangeError(input) !== null);
				}
			)
		);
	});
});
