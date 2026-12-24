// The notice of a progress save whose connection dropped names the
// tracker, the show and — for a series — the episode, in every locale:
// it may change a minute after the episode played, with the viewer on
// another episode or page, and a notice that named less would not say
// which save it was about. Read from the catalogues as files, so the
// test states what each locale carries.

import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

const ROOT = resolve(process.cwd(), 'messages');
const LOCALES = readdirSync(ROOT, { withFileTypes: true })
	.filter((d) => d.isDirectory())
	.map((d) => d.name)
	.sort();

function account(locale: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(ROOT, locale, 'account.json'), 'utf8'));
}

/** The placeholders a message carries, sorted. */
const placeholders = (text: unknown) =>
	[...String(text).matchAll(/\{(\w+)\}/g)].map((x) => x[1]).sort();

describe('the dropped-save notice', () => {
	it('covers every shipped locale', () => {
		expect(LOCALES).toEqual(['en', 'es-419', 'pt-BR', 'ru']);
	});

	for (const locale of LOCALES) {
		it(`names the tracker, the show and the episode in ${locale}`, () => {
			const a = account(locale);
			for (const key of ['unreached_retrying', 'unreached_failed']) {
				expect(placeholders(a[key]), key).toEqual(['episode', 'provider', 'title']);
			}
			for (const key of ['unreached_retrying_single', 'unreached_failed_single']) {
				expect(placeholders(a[key]), key).toEqual(['provider', 'title']);
			}
		});
	}
});
