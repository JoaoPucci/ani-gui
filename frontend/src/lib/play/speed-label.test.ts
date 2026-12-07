import { afterEach, describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { getLocale, locales, overwriteGetLocale } from '$lib/paraglide/runtime';
import { speedRate } from './speed-label';

const initialLocale = getLocale();
afterEach(() => overwriteGetLocale(() => initialLocale));

describe('speedRate', () => {
	test.each([
		['en', '0.75'],
		['es-419', '0.75'],
		['pt-BR', '0,75'],
		['ru', '0,75']
	])('three quarters in %s is %s', (locale, written) => {
		expect(speedRate(0.75, locale)).toBe(written);
	});

	test('a rate has the decimals it needs and no more', () => {
		expect(speedRate(2, 'en')).toBe('2');
		expect(speedRate(2, 'ru')).toBe('2');
		expect(speedRate(1.5, 'en')).toBe('1.5');
		expect(speedRate(1.5, 'pt-BR')).toBe('1,5');
		expect(speedRate(1.25, 'pt-BR')).toBe('1,25');
	});

	test("without a locale it is written in the session's", () => {
		overwriteGetLocale(() => 'ru');
		expect(speedRate(1.75)).toBe('1,75');
		overwriteGetLocale(() => 'en');
		expect(speedRate(1.75)).toBe('1.75');
	});

	test('in every locale the app ships it is the same digits, and reads back as the rate', () => {
		fc.assert(
			fc.property(
				// Quarter steps, as the list's are, to well past its fastest.
				fc.integer({ min: 1, max: 64 }).map((quarters) => quarters / 4),
				fc.constantFrom(...locales),
				(rate, locale) => {
					const written = speedRate(rate, locale);
					expect(written).toMatch(/^\d{1,2}([.,]\d{1,2})?$/);
					// The digits are English's; only the mark between them moves.
					expect(written.replace(',', '.')).toBe(speedRate(rate, 'en'));
					expect(Number(written.replace(',', '.'))).toBe(rate);
				}
			)
		);
	});
});
