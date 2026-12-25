import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import type { CardText } from './card-look';
import { heldCardAria } from './held-card-aria';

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
