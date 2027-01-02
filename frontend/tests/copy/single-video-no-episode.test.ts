// A show of one video (a film, a finished one-episode special) is
// never called an episode. `src/lib/play/single-video-copy.test.ts`
// holds the code to picking the `*_single` message for such a show;
// this file holds what those messages say: no `*_single` message, in
// any locale, names an episode in that locale's words.
//
// The words. Each locale's are the ones its own catalogue uses for an
// episode, and the second case below keeps it that way: every message
// whose English names an episode, outside the `*_single` ones, names
// one in its locale's words too, unless it is on that locale's short
// list of messages that leave the word out. A word a translator brings
// in for "episode" in such a message fails that case until it is added
// here, so the list follows the catalogue rather than a guess at it.
// A word used only in `*_single` messages, or only where the English
// names no episode, is not seen by that case. Beside them:
//   - the English words in every locale, since every catalogue keeps
//     English where a text is a name (the download's file-name
//     template keeps "Episode N");
//   - in Russian, every case of "серия", the everyday word for an
//     episode, which the catalogue does not use and a translator may
//     reach for; "эпизод" is read as a stem, so each of its cases
//     counts;
//   - "Ep" and "Eps", and Russian "Эп", the abbreviations the
//     catalogues use.
// A word stands alone: no letter of any script touches it on either
// side, which `\b` cannot say for accented or Cyrillic letters. A
// placeholder (`{episode}`) is not text a viewer reads, and is taken
// out first.
//
// Which messages. A message's name is its file's name, an underscore
// and its key (docs/i18n.md), and the rule reads every name ending in
// `_single`, except the few where the suffix means something else
// (`OTHER_SINGLE`). Not covered: a message for a show of one video
// that is not named `*_single`, and a word for an episode none of the
// lists below holds.
//
// Reads the namespace sources as data, like the other copy pins here,
// and the locales from the project's own settings.

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const MESSAGES = fileURLToPath(new URL('../../messages/', import.meta.url));
const SETTINGS = fileURLToPath(new URL('../../project.inlang/settings.json', import.meta.url));

const LOCALES = (JSON.parse(readFileSync(SETTINGS, 'utf8')) as { locales: string[] }).locales;

const word = (terms: string) => new RegExp(`(?<!\\p{L})(${terms})(?!\\p{L})`, 'iu');

const ENGLISH = 'episodes?|eps?';
const EPISODE: Record<string, RegExp> = {
	en: word(ENGLISH),
	'es-419': word(`${ENGLISH}|episodios?`),
	'pt-BR': word(`${ENGLISH}|episódios?`),
	ru: word(`${ENGLISH}|эпизод\\p{L}*|эп|сери(я|и|ю|ей|й|ям|ями|ях)`)
};

/** Messages named `*_single` that are not the copy for a show of one
 *  video. */
const OTHER_SINGLE: Record<string, string> = {
	download_bar_ep_label_single: 'a download of one episode, beside a range of them',
	download_dock_ep_label_single: 'a download of one episode, beside a range of them',
	diagnostics_tips_kind_single: 'an onboarding tip shown on its own'
};

/** Messages that name an episode in English and leave the word out in
 *  a locale: "play next automatically" says "next" alone. */
const LEAVES_IT_OUT: Record<string, string[]> = {
	en: [],
	'es-419': [
		'play_auto_play_aria_label',
		'settings_field_auto_play_next_key',
		'settings_auto_play_next_aria_label'
	],
	'pt-BR': [
		'play_auto_play_aria_label',
		'settings_field_auto_play_next_key',
		'settings_auto_play_next_aria_label'
	],
	ru: []
};

/** Every text a message can show: a plain string and each plural
 *  variant. */
function texts(value: unknown): string[] {
	if (typeof value === 'string') return [value];
	if (Array.isArray(value))
		return value.flatMap((v) => Object.values((v as { match: Record<string, string> }).match));
	return [];
}

/** What a viewer reads of `text`: its placeholders taken out. */
const shown = (text: string) => text.replace(/\{[^{}]*\}/g, ' ');

/** Every message of `locale`, by its name. */
function catalogue(locale: string): Map<string, string[]> {
	const messages = new Map<string, string[]>();
	for (const file of readdirSync(`${MESSAGES}${locale}`).filter((f) => f.endsWith('.json'))) {
		const namespace = file.slice(0, -'.json'.length);
		const body = JSON.parse(readFileSync(`${MESSAGES}${locale}/${file}`, 'utf8')) as Record<
			string,
			unknown
		>;
		for (const [key, value] of Object.entries(body)) {
			if (key.startsWith('$')) continue;
			messages.set(`${namespace}_${key}`, texts(value).map(shown));
		}
	}
	return messages;
}

const english = catalogue('en');
const namesAnEpisode = (locale: string, said: string[] | undefined) =>
	(said ?? []).some((text) => EPISODE[locale].test(text));

describe('a show of one video is not called an episode', () => {
	it('has the words for an episode of every locale the app ships', () => {
		expect(Object.keys(EPISODE).sort()).toEqual([...LOCALES].sort());
	});

	it('keeps its exceptions to messages that are there', () => {
		for (const name of Object.keys(OTHER_SINGLE)) expect(english.has(name), name).toBe(true);
	});

	it.each(LOCALES)('in %s, no message for one video names an episode', (locale) => {
		const found = [...catalogue(locale)]
			.filter(([name]) => name.endsWith('_single') && !(name in OTHER_SINGLE))
			.filter(([, said]) => namesAnEpisode(locale, said))
			.map(([name, said]) => `${name}: ${said.join(' | ')}`);
		expect(found).toEqual([]);
	});

	it.each(LOCALES)('in %s, the words are the ones its messages use for an episode', (locale) => {
		const messages = catalogue(locale);
		const leftOut = [...english]
			.filter(([name]) => !name.endsWith('_single'))
			.filter(([, said]) => namesAnEpisode('en', said))
			.filter(([name]) => !namesAnEpisode(locale, messages.get(name)))
			.map(([name]) => name)
			.sort();
		expect(leftOut).toEqual([...LEAVES_IT_OUT[locale]].sort());
	});
});
