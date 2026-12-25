// The show a progress save is for, as the notice about that save names
// it (`drop-copy.ts`): its title, and whether it is one video, named
// without an episode. Handed down from the surface that played it, which
// has the show's record at hand, so a notice that changes a minute later
// names the show even once the viewer has moved on.

import { singleOf } from '$lib/detail/play-label';

/** The show a progress save is for, as its notice names it. */
export interface ShowName {
	/** The title the app shows for it. */
	title: string;
	/** Whether it is one video — a film, or a finished show of one
	 *  episode (`isSingleVideo`) — named without an episode. */
	single: boolean;
}

/** The name of `show` as Kitsu describes it, or of the play's `title`
 *  when the show's record is not at hand or has no title (a series,
 *  then, when there is no record to say otherwise). */
export function showNameOf(
	show: {
		canonical_title?: string | null;
		subtype?: string | null;
		episode_count?: number | null;
		status?: string | null;
	} | null,
	title: string
): ShowName {
	return { title: show?.canonical_title || title, single: singleOf(show) };
}

/** About how many characters of a title a notice's sentence carries. */
export const SHORT_TITLE_MAX = 40;

/** How far back from a cut inside a word it may move to end on a whole
 *  word instead. */
const WORD_REACH = 10;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const isSpace = (grapheme: string | undefined) => grapheme !== undefined && grapheme.trim() === '';
/** What a cut never leaves before its "…": a space, or a dash, colon,
 *  comma or semicolon that led on to the words cut. */
const isLoose = (grapheme: string | undefined) =>
	isSpace(grapheme) || /^[\p{Pd}:;,]$/u.test(grapheme ?? '');

/** `title` as a notice's sentence carries it: at most `max` characters,
 *  a longer one cut with a trailing "…". Characters are what a reader
 *  sees — graphemes — so no kanji, emoji or accented letter is split. A
 *  cut that falls inside a word moves back to the end of the word
 *  before, when that is near, and never leaves a space, dash, colon,
 *  comma or semicolon before the "…". Never longer than `max`, nor
 *  shorter than the "…" alone. */
export function shortTitle(title: string, max: number = SHORT_TITLE_MAX): string {
	max = Math.max(max, 1);
	const all = Array.from(graphemes.segment(title), (part) => part.segment);
	if (all.length <= max) return title;
	let kept = all.slice(0, max - 1);
	if (!isSpace(all[max - 1])) {
		const space = kept.findLastIndex(isSpace);
		if (space >= 0 && kept.length - space <= WORD_REACH) kept = kept.slice(0, space);
	}
	while (isLoose(kept.at(-1))) kept.pop();
	return `${kept.join('')}…`;
}
