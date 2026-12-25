// A dropped save's notice carries the show's title in a sentence: a long
// one is cut to about forty characters with a trailing "…", so the
// sentence around it stays short. Characters are what a reader sees —
// graphemes — so a cut never splits a kanji, an emoji or a letter from
// its accent. A cut ends on a whole word when one ends near it.

import { describe, expect, it } from 'vitest';

import { SHORT_TITLE_MAX, shortTitle } from './show-name';

const graphemes = (text: string) => [
	...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)
];

describe('a title in a notice', () => {
	it('is about forty characters at most', () => {
		expect(SHORT_TITLE_MAX).toBe(40);
	});

	it('is left as it is when it fits', () => {
		expect(shortTitle('Frieren: Beyond Journey’s End')).toBe('Frieren: Beyond Journey’s End');
		const forty = 'x'.repeat(40);
		expect(shortTitle(forty)).toBe(forty);
	});

	it('is cut with a trailing "…" when longer, forty characters with it', () => {
		const long = 'That Time I Got Reincarnated as a Slime Season 3: Visions of Coleus';
		const short = shortTitle(long);
		expect(short).toBe('That Time I Got Reincarnated as a Slime…');
		expect(graphemes(short)).toHaveLength(40);
	});

	it('leaves no space before the "…"', () => {
		// The 39th character is a space: the cut drops it.
		const long = 'Is It Wrong to Try to Pick Up Girls in a Dungeon? IV';
		expect(shortTitle(long)).toBe('Is It Wrong to Try to Pick Up Girls in…');
	});

	it('ends on a whole word when one ends near the cut', () => {
		// Cut at forty, it would end on the "S" of "Season": it ends after
		// "Reincarnation" instead.
		expect(shortTitle('Mushoku Tensei: Jobless Reincarnation Season 2 Part 2')).toBe(
			'Mushoku Tensei: Jobless Reincarnation…'
		);
	});

	it('leaves no dash or colon before the "…"', () => {
		expect(shortTitle('Shingeki no Kyojin: The Final Season - Kanketsu-hen')).toBe(
			'Shingeki no Kyojin: The Final Season…'
		);
		expect(shortTitle('Ore dake Level Up na Ken: Season 2 - Arise from the Shadow')).toBe(
			'Ore dake Level Up na Ken: Season 2…'
		);
		expect(shortTitle('Kaguya-sama wa Kokurasetai: Ultra Romantic, the Movie')).toBe(
			'Kaguya-sama wa Kokurasetai: Ultra…'
		);
	});

	it('is never longer than it is asked to be, the "…" at least', () => {
		expect(shortTitle('hello world foo', 0)).toBe('…');
		expect(shortTitle('hello world foo', 1)).toBe('…');
		expect(shortTitle('hello world foo', 7)).toBe('hello…');
	});

	it('cuts inside a word when none ends near the cut', () => {
		const word = 'Supercalifragilisticexpialidocious';
		expect(shortTitle(`A ${word}${word}`)).toBe(`A ${word}${word}`.slice(0, 39) + '…');
	});

	it('never splits a kanji, an emoji or a letter from its accent', () => {
		const kanji = '葬送のフリーレン'.repeat(6);
		expect(shortTitle(kanji)).toBe(kanji.slice(0, 39) + '…');
		const family = '👨‍👩‍👧';
		const emoji = family.repeat(45);
		expect(shortTitle(emoji)).toBe(family.repeat(39) + '…');
		const flags = '🇯🇵'.repeat(45);
		expect(shortTitle(flags)).toBe('🇯🇵'.repeat(39) + '…');
		const accented = 'e\u0301'.repeat(45);
		expect(shortTitle(accented)).toBe('e\u0301'.repeat(39) + '…');
	});
});
