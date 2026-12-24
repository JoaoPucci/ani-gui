// The dropped-save notice shows a long title cut short, so its sentence
// stays short, and gives a screen reader the whole title: in every
// locale, for a series and for a single video.

import { afterEach, describe, expect, it } from 'vitest';

import { getLocale, locales, overwriteGetLocale } from '$lib/paraglide/runtime';
import { dropWords } from './drop-copy';
import { shortTitle } from './show-name';

const initial = getLocale();
afterEach(() => overwriteGetLocale(() => initial));

const LONG = 'Mushoku Tensei: Jobless Reincarnation Season 2 Part 2 — The Long Road';
const SHORT = shortTitle(LONG);

describe('the notice of a dropped save of a long-titled show', () => {
	it('covers every shipped locale', () => {
		expect([...locales].sort()).toEqual(['en', 'es-419', 'pt-BR', 'ru']);
	});

	it('cuts the title it shows', () => {
		expect(SHORT).not.toBe(LONG);
	});

	for (const locale of locales) {
		for (const single of [false, true]) {
			it(`shows the short title and speaks the whole one in ${locale}${single ? ', for a single video' : ''}`, () => {
				overwriteGetLocale(() => locale);
				const words = dropWords('anilist', { title: LONG, single }, 7);
				for (const shown of [words.retrying, words.failed]) {
					expect(shown).toContain(SHORT);
					expect(shown).not.toContain(LONG);
				}
				expect(words.spoken?.retrying).toContain(LONG);
				expect(words.spoken?.failed).toContain(LONG);
				// The same sentence, but for the title.
				expect(words.spoken?.retrying.replace(LONG, SHORT)).toBe(words.retrying);
				expect(words.spoken?.failed.replace(LONG, SHORT)).toBe(words.failed);
			});
		}
	}

	it('says the same thing aloud as on screen when the title fits', () => {
		const words = dropWords('mal', { title: 'Frieren', single: false }, 5);
		expect(words.spoken).toEqual({ retrying: words.retrying, failed: words.failed });
	});
});
