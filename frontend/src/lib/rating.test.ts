import { afterEach, describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { getLocale, locales, overwriteGetLocale } from '$lib/paraglide/runtime';
import { ratingLabel } from './rating';

const initialLocale = getLocale();
afterEach(() => overwriteGetLocale(() => initialLocale));

describe('ratingLabel', () => {
	test('a show with no rating has no label', () => {
		expect(ratingLabel(null, 'en')).toBeNull();
	});

	test.each([
		['en', '8.4'],
		['es-419', '8.4'],
		['pt-BR', '8,4'],
		['ru', '8,4']
	])('84.12 in %s is %s', (locale, label) => {
		expect(ratingLabel(84.12, locale)).toBe(label);
	});

	test('the decimal is kept when it is a zero', () => {
		expect(ratingLabel(80, 'en')).toBe('8.0');
		expect(ratingLabel(100, 'pt-BR')).toBe('10,0');
		expect(ratingLabel(0, 'ru')).toBe('0,0');
	});

	test('a rating halfway between two labels takes the higher', () => {
		// 8.45 is stored a hair under itself, and `toFixed` cut it to 8.4.
		expect(ratingLabel(84.5, 'en')).toBe('8.5');
		expect(ratingLabel(82.5, 'pt-BR')).toBe('8,3');
	});

	test("without a locale it is written in the session's", () => {
		overwriteGetLocale(() => 'pt-BR');
		expect(ratingLabel(84.12)).toBe('8,4');
		overwriteGetLocale(() => 'en');
		expect(ratingLabel(84.12)).toBe('8.4');
	});

	test('in every locale the app ships it is the same digits, one of them after the mark', () => {
		fc.assert(
			fc.property(
				fc.double({ min: 0, max: 100, noNaN: true }),
				fc.constantFrom(...locales),
				(rating, locale) => {
					const label = ratingLabel(rating, locale) ?? '';
					expect(label).toMatch(/^\d{1,2}[.,]\d$/);
					// The digits are English's; only the mark between them moves.
					expect(label.replace(',', '.')).toBe(ratingLabel(rating, 'en'));
					// One decimal of the value, to within the rounding.
					expect(Math.abs(Number(label.replace(',', '.')) - rating / 10)).toBeLessThanOrEqual(
						0.05 + 1e-9
					);
				}
			)
		);
	});
});
