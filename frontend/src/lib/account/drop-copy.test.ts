// The words of the notice a progress save whose connection dropped puts
// up, in the English the maintainer approved: the tracker, the episode
// and the show, or the title alone for a single video.

import { describe, expect, it } from 'vitest';

import { retryingText, unsavedText } from './drop-copy';

const frieren = { title: 'Frieren', single: false };
const yourName = { title: 'Your Name', single: true };

describe('the notice of a save whose connection dropped', () => {
	it('names the tracker, the episode and the show while the save is tried again', () => {
		expect(retryingText('anilist', frieren, 5)).toBe(
			"Couldn't reach AniList. Trying again to save episode 5 of Frieren…"
		);
		expect(retryingText('mal', frieren, 12)).toBe(
			"Couldn't reach MyAnimeList. Trying again to save episode 12 of Frieren…"
		);
	});

	it('says which save could not be made once every try dropped', () => {
		expect(unsavedText('anilist', frieren, 5)).toBe(
			"Couldn't save episode 5 of Frieren to AniList."
		);
		expect(unsavedText('mal', frieren, 5)).toBe(
			"Couldn't save episode 5 of Frieren to MyAnimeList."
		);
	});

	it('names a single video by its title alone', () => {
		expect(retryingText('anilist', yourName, 1)).toBe(
			"Couldn't reach AniList. Trying again to save Your Name…"
		);
		expect(unsavedText('mal', yourName, 1)).toBe("Couldn't save Your Name to MyAnimeList.");
	});
});
