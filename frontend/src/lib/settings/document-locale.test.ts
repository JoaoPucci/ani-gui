import { describe, expect, test, vi } from 'vitest';
import fc from 'fast-check';
import { getTextDirection, locales } from '$lib/paraglide/runtime';
import { applyDocumentLocale, type DocumentLocaleDeps } from './document-locale';

function deps(over: Partial<DocumentLocaleDeps> = {}): DocumentLocaleDeps {
	return {
		root: { lang: '', dir: '' },
		getLocale: () => 'pt-BR',
		getTextDirection: () => 'ltr',
		...over
	};
}

describe('applyDocumentLocale', () => {
	test('the document takes the language the session runs in', () => {
		const d = deps();
		applyDocumentLocale(d);
		expect(d.root).toEqual({ lang: 'pt-BR', dir: 'ltr' });
	});

	test('the direction is asked for that locale, and written as answered', () => {
		const getTextDirection = vi.fn(() => 'rtl' as const);
		const d = deps({ getLocale: () => 'ar', getTextDirection });
		applyDocumentLocale(d);
		expect(getTextDirection).toHaveBeenCalledWith('ar');
		expect(d.root).toEqual({ lang: 'ar', dir: 'rtl' });
	});

	test('what the template or an earlier call left is replaced', () => {
		const d = deps({ root: { lang: 'en', dir: 'rtl' }, getLocale: () => 'ru' });
		applyDocumentLocale(d);
		expect(d.root).toEqual({ lang: 'ru', dir: 'ltr' });
	});

	test('with no locale resolved the document is left as it is', () => {
		const getTextDirection = vi.fn(() => 'ltr' as const);
		const d = deps({
			root: { lang: '', dir: '' },
			getLocale: () => {
				throw new Error('no strategy resolved');
			},
			getTextDirection
		});
		applyDocumentLocale(d);
		expect(d.root).toEqual({ lang: '', dir: '' });
		expect(getTextDirection).not.toHaveBeenCalled();
	});

	test.each([...locales])('%s, a locale the app ships, reads left to right', (locale) => {
		const d = deps({ getLocale: () => locale, getTextDirection });
		applyDocumentLocale(d);
		expect(d.root).toEqual({ lang: locale, dir: 'ltr' });
	});

	test('whatever the locale and the direction, the document says exactly those', () => {
		fc.assert(
			fc.property(
				fc.string({ minLength: 1 }),
				fc.constantFrom('ltr' as const, 'rtl' as const),
				fc.string(),
				fc.string(),
				(locale, direction, lang, dir) => {
					const d = deps({
						root: { lang, dir },
						getLocale: () => locale,
						getTextDirection: () => direction
					});
					applyDocumentLocale(d);
					expect(d.root).toEqual({ lang: locale, dir: direction });
				}
			)
		);
	});
});
