// The words of "Is this the show you meant?", in every locale.
//
// When a Continue card's show was only a guess, the app asks whether
// it is the show the user meant, and if not, which show it is. How the
// app keeps the answer (a link from the history line to a Kitsu show,
// made because the show was guessed) is the app's concern, not the
// user's. So none of the messages of that flow, on any surface (the
// player's slip and ⋯ entry, the picker, Home's pill and failed resume,
// the show page's line), speaks of linking, of a guess, or of the
// Continue row as a thing: the user is asked about a show and told
// which show plays. And like the rest of the app's text, none joins
// two sentences with a semicolon.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(__dirname, '..', '..', 'messages');

/** The flow's messages: each bundle's keys of it. */
const flow: Record<string, (key: string) => boolean> = {
	'detail.json': (k) => k.startsWith('link_'),
	'home.json': (k) => k.startsWith('link_') || k === 'resume_guess_note',
	'play.json': (k) => k.startsWith('link_')
};

/** What each locale's words for the app's side of it look like. */
const unsaid: Record<string, RegExp[]> = {
	en: [/link/i, /guess/i, /match/i, /continue watching/i, /continue card/i],
	'pt-BR': [
		/vincul/i,
		/v[íi]nculo/i,
		/deduz/i,
		/adivinh/i,
		/palpite/i,
		/correspond[êe]ncia/i,
		/continuar assistindo/i
	],
	'es-419': [
		/vincul/i,
		/v[íi]nculo/i,
		/deduc/i,
		/dedujo/i,
		/adivin/i,
		/coincidencia/i,
		/tarjeta de/i
	],
	ru: [/связ/i, /угада/i, /сопостав/i, /продолжить просмотр/i]
};

/** A message's texts: itself, or each of its variants' (a message
 *  that says one and many apart). */
function texts(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (!Array.isArray(value)) return [];
	return value.flatMap((variant) =>
		Object.values((variant as { match?: Record<string, string> }).match ?? {})
	);
}

function messages(locale: string): [string, string][] {
	return Object.entries(flow).flatMap(([file, ours]) => {
		const bundle = JSON.parse(readFileSync(join(root, locale, file), 'utf8')) as Record<
			string,
			unknown
		>;
		return Object.entries(bundle)
			.filter(([k]) => ours(k))
			.flatMap(([k, v]) => texts(v).map((text) => [`${file}:${k}`, text] as [string, string]));
	});
}

describe('the show question', () => {
	for (const [locale, words] of Object.entries(unsaid)) {
		it(`asks about a show, never about a link or a guess, in ${locale}`, () => {
			const said = messages(locale).filter(([, text]) => words.some((w) => w.test(text)));
			expect(said).toEqual([]);
		});

		it(`joins no two sentences with a semicolon in ${locale}`, () => {
			expect(messages(locale).filter(([, text]) => text.includes(';'))).toEqual([]);
		});
	}

	// One word per idea: in this flow Spanish calls the show "anime", as
	// the show page does, never "serie", and Russian asks to try again
	// with «снова», not «ещё раз».
	const elsewhere: Record<string, RegExp[]> = {
		'es-419': [/\bseries?\b/i],
		ru: [/ещё раз/i, /еще раз/i]
	};
	for (const [locale, words] of Object.entries(elsewhere)) {
		it(`uses the app's one word for each idea in ${locale}`, () => {
			const said = messages(locale).filter(([, text]) => words.some((w) => w.test(text)));
			expect(said).toEqual([]);
		});
	}

	it('has every message of it in every locale', () => {
		const keys = (l: string) => [...new Set(messages(l).map(([k]) => k))];
		for (const locale of Object.keys(unsaid))
			expect(keys(locale).sort()).toEqual(keys('en').sort());
	});
});
