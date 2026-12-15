import { describe, expect, it } from 'vitest';
import type { KitsuPosterImage, KitsuAnimeRef, KitsuEpisode } from '$lib/api';
import {
	cardText,
	decideLook,
	heldCardAria,
	offeredEpisode,
	posterSource,
	visibleImage,
	type CardText,
	type LookInputs
} from './card-look';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { m } from '$lib/paraglide/messages';
const proxy = (u: string | null) => (u ? `proxy:${u}` : null);

function ref(id: string, poster: string | null = `https://img/${id}.jpg`): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		canonical_title: `Show ${id}`,
		poster_image: poster
			? { tiny: null, small: null, medium: poster, large: null, original: null }
			: null
	});
}

function ep(thumb: string | null, title: string | null = 'An Episode'): KitsuEpisode {
	return {
		id: 'e',
		canonical_title: title,
		season_number: 1,
		number: 4,
		relative_number: 4,
		length: 24,
		synopsis: null,
		airdate: null,
		thumbnail: thumb ? { original: thumb } : null
	};
}

function inputs(over: Partial<LookInputs> = {}): LookInputs {
	// The card offers episode 4, the episode ep() describes.
	return {
		match: undefined,
		episode: undefined,
		offered: 4,
		capReached: false,
		text: null,
		...over
	};
}

describe('decideLook', () => {
	it('is a skeleton while the row is being matched, whatever else is known', () => {
		expect(decideLook(inputs(), proxy)).toBeNull();
		expect(
			decideLook(inputs({ episode: ep('https://t/1.jpg'), capReached: true }), proxy)
		).toBeNull();
	});

	it('settles on the placeholder when the row has no match', () => {
		expect(decideLook(inputs({ match: null }), proxy)).toEqual({
			image: null,
			matchId: null,
			episode: null
		});
	});

	it('is a skeleton while a matched card waits for its episode details', () => {
		expect(decideLook(inputs({ match: ref('1') }), proxy)).toBeNull();
	});

	it("waits through another episode's details, then settles on the poster at the cap", () => {
		const stale = inputs({ match: ref('1'), offered: 5, episode: ep('https://t/1.jpg') });
		expect(decideLook(stale, proxy)).toBeNull();
		expect(decideLook({ ...stale, capReached: true }, proxy)).toEqual({
			image: { src: 'proxy:https://img/1.jpg', fallback: null },
			matchId: '1',
			episode: 5
		});
	});

	it('settles on the thumbnail, with the poster to fall back on', () => {
		expect(decideLook(inputs({ match: ref('1'), episode: ep('https://t/1.jpg') }), proxy)).toEqual({
			image: { src: 'proxy:https://t/1.jpg', fallback: 'proxy:https://img/1.jpg' },
			matchId: '1',
			episode: 4
		});
	});

	it('settles on the poster when the episode has no thumbnail, or no details at all', () => {
		const poster = {
			image: { src: 'proxy:https://img/1.jpg', fallback: null },
			matchId: '1',
			episode: 4
		};
		expect(decideLook(inputs({ match: ref('1'), episode: ep(null) }), proxy)).toEqual(poster);
		expect(decideLook(inputs({ match: ref('1'), episode: null }), proxy)).toEqual(poster);
	});

	it('settles on the poster once the wait runs out', () => {
		expect(decideLook(inputs({ match: ref('1'), capReached: true }), proxy)).toEqual({
			image: { src: 'proxy:https://img/1.jpg', fallback: null },
			matchId: '1',
			episode: 4
		});
	});

	it('settles on the placeholder when neither picture exists', () => {
		expect(decideLook(inputs({ match: ref('1', null), episode: null }), proxy)).toEqual({
			image: null,
			matchId: '1',
			episode: 4
		});
		expect(decideLook(inputs({ match: ref('1', null), capReached: true }), proxy)).toEqual({
			image: null,
			matchId: '1',
			episode: 4
		});
	});

	it('keeps a thumbnail with no poster behind it', () => {
		expect(
			decideLook(inputs({ match: ref('1', null), episode: ep('https://t/1.jpg') }), proxy)
		).toEqual({
			image: { src: 'proxy:https://t/1.jpg', fallback: null },
			matchId: '1',
			episode: 4
		});
	});
});

describe('offeredEpisode', () => {
	const four = ep('https://t/4.jpg');
	it('passes details for the offered episode, by number or relative number', () => {
		expect(offeredEpisode(four, 4)).toBe(four);
		const absolute = { ...four, number: 28 };
		expect(offeredEpisode(absolute, 4)).toBe(absolute);
	});
	it("treats another episode's details as not arrived", () => {
		expect(offeredEpisode(four, 5)).toBeUndefined();
	});
	it('treats an answer fetched for another episode as not arrived, "nothing" included', () => {
		expect(offeredEpisode(null, 5, 4)).toBeUndefined();
		expect(offeredEpisode(four, 5, 4)).toBeUndefined();
		expect(offeredEpisode(null, 5, 5)).toBeNull();
		expect(offeredEpisode(four, 4, 4)).toBe(four);
	});
	it('lets "no details" and "not asked yet" stand, and anything when nothing is offered', () => {
		expect(offeredEpisode(null, 4)).toBeNull();
		expect(offeredEpisode(undefined, 4)).toBeUndefined();
		expect(offeredEpisode(four, null)).toBe(four);
	});
});

describe('posterSource', () => {
	it('prefers the medium poster and falls through the sizes', () => {
		const sized = (p: Partial<KitsuPosterImage>) =>
			kitsuRefAnswer({
				id: '1',
				poster_image: { tiny: null, small: null, medium: null, large: null, original: null, ...p }
			});
		expect(posterSource(sized({ medium: 'm', large: 'l' }))).toBe('m');
		expect(posterSource(sized({ large: 'l', small: 's' }))).toBe('l');
		expect(posterSource(sized({ small: 's', original: 'o' }))).toBe('s');
		expect(posterSource(sized({ original: 'o' }))).toBe('o');
		expect(posterSource(sized({}))).toBeNull();
		expect(posterSource(null)).toBeNull();
		expect(posterSource(undefined)).toBeNull();
	});
});

describe('cardText', () => {
	it("carries the show's name, the episode title and the number on the artwork", () => {
		expect(cardText(ep(null, 'Title'), false, 5, 'Bebop')).toEqual({
			show: 'Bebop',
			tag: 5,
			title: 'Title',
			episodeLabel: null,
			range: null
		});
	});
	it('falls back to an "Episode N" line when the episode has no title', () => {
		expect(cardText(ep(null, null), false, 5, 'Bebop')).toEqual({
			show: 'Bebop',
			tag: 5,
			title: null,
			episodeLabel: 5,
			range: null
		});
		expect(cardText(undefined, false, 5, 'Bebop')).toEqual({
			show: 'Bebop',
			tag: 5,
			title: null,
			episodeLabel: 5,
			range: null
		});
	});
	it("names a video that holds the episodes after its own too as their range, in place of the first one's title", () => {
		expect(cardText(ep(null, 'Title'), false, 1, 'Gintama', 2)).toEqual({
			show: 'Gintama',
			tag: 1,
			title: null,
			episodeLabel: null,
			range: '1–2'
		});
		// A file of its episode alone is that episode.
		expect(cardText(ep(null, 'Title'), false, 1, 'Gintama', 1).range).toBeNull();
		expect(cardText(ep(null, 'Title'), false, 1, 'Gintama', null).title).toBe('Title');
	});
	it('gives a single-video show no number and no episode line', () => {
		expect(cardText(null, true, 1, 'Bebop')).toEqual({
			show: 'Bebop',
			tag: null,
			title: null,
			episodeLabel: null,
			range: null
		});
	});
});

describe('heldCardAria', () => {
	const text = (over: Partial<CardText>): CardText => ({
		show: 'Gintama',
		tag: 2,
		title: null,
		episodeLabel: 2,
		range: null,
		...over
	});
	it('names the show and the episode the card offers', () => {
		expect(heldCardAria(text({}), 'x')).toBe(
			m.home_card_held_episode_aria({ title: 'Gintama', episode: '2' })
		);
	});
	it('names the episodes of a video that holds several, as several', () => {
		expect(heldCardAria(text({ tag: 1, range: '1–2', episodeLabel: null }), 'x')).toBe(
			m.home_card_held_episodes_aria({ title: 'Gintama', range: '1–2' })
		);
	});
	it('names the show alone for a single video, or before the text is in', () => {
		expect(heldCardAria(text({ tag: null }), 'x')).toBe(
			m.home_card_held_aria({ title: 'Gintama' })
		);
		expect(heldCardAria(null, 'Fallback')).toBe(m.home_card_held_aria({ title: 'Fallback' }));
	});
});

describe('visibleImage', () => {
	const image = { src: 'thumb', fallback: 'poster' };
	it('shows the image, then its fallback, then nothing as each fails', () => {
		expect(visibleImage(image, {})).toBe('thumb');
		expect(visibleImage(image, { thumb: true })).toBe('poster');
		expect(visibleImage(image, { thumb: true, poster: true })).toBeNull();
		expect(visibleImage({ src: 'thumb', fallback: null }, { thumb: true })).toBeNull();
		expect(visibleImage(null, {})).toBeNull();
	});
});
