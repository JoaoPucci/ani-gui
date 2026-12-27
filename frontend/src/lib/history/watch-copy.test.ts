// The notice of a watch the history did not take names the show and
// the episode, a single video by its title alone, in every locale; a
// long title is cut short on screen and spoken whole.

import { afterEach, describe, expect, it } from 'vitest';

import { getLocale, locales, overwriteGetLocale } from '$lib/paraglide/runtime';
import { shortTitle } from '$lib/account/show-name';
import { m } from '$lib/paraglide/messages';
import { watchRetryingText, watchUnsavedText, watchWords } from './watch-copy';

const initial = getLocale();
afterEach(() => overwriteGetLocale(() => initial));

const FRIEREN = { title: 'Frieren', single: false };
const FILM = { title: 'Your Name', single: true };
const LONG = 'Mushoku Tensei: Jobless Reincarnation Season 2 Part 2 — The Long Road';

describe('the words of a watch the history did not take', () => {
	it('name the episode and the show of a series', () => {
		expect(watchRetryingText(FRIEREN, 5)).toBe(
			m.play_watch_retrying({ episode: 5, title: 'Frieren' })
		);
		expect(watchUnsavedText(FRIEREN, 5)).toBe(
			m.play_watch_failed({ episode: 5, title: 'Frieren' })
		);
	});

	it('name a single video by its title alone', () => {
		expect(watchRetryingText(FILM, 1)).toBe(m.play_watch_retrying_single({ title: 'Your Name' }));
		expect(watchUnsavedText(FILM, 1)).toBe(m.play_watch_failed_single({ title: 'Your Name' }));
	});

	it('say the same aloud as on screen when the title fits', () => {
		const words = watchWords(FRIEREN, 5);
		expect(words.spoken).toEqual({ retrying: words.retrying, failed: words.failed });
	});

	for (const locale of locales) {
		for (const single of [false, true]) {
			it(`show a long title cut short and speak it whole in ${locale}${single ? ', for a single video' : ''}`, () => {
				overwriteGetLocale(() => locale);
				const words = watchWords({ title: LONG, single }, 7);
				for (const shown of [words.retrying, words.failed]) {
					expect(shown).toContain(shortTitle(LONG));
					expect(shown).not.toContain(LONG);
					expect(shown).not.toContain('……');
				}
				expect(words.spoken?.retrying).toContain(LONG);
				expect(words.spoken?.failed).toContain(LONG);
				if (!single) {
					expect(words.spoken?.retrying).toContain('7');
					expect(words.spoken?.failed).toContain('7');
				}
			});
		}
	}
});
