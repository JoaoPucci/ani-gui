// The name a progress save's notice gives its show: the title the app
// shows, and whether it is one video, as the app's other copy decides.

import { describe, expect, it } from 'vitest';

import { showNameOf } from './show-name';

const frieren = { title: 'Frieren', single: false };
const yourName = { title: 'Your Name', single: true };

describe('showNameOf', () => {
	it("is the show's title, a series unless Kitsu says it is one video", () => {
		const show = {
			canonical_title: 'Frieren',
			subtype: 'TV',
			episode_count: 28,
			status: 'finished'
		};
		expect(showNameOf(show, 'frieren search title')).toEqual(frieren);
	});

	it('is one video for a film, or a finished show of one episode', () => {
		expect(
			showNameOf({ canonical_title: 'Your Name', subtype: 'movie', episode_count: 1 }, 'x')
		).toEqual(yourName);
		expect(
			showNameOf(
				{ canonical_title: 'An OVA', subtype: 'OVA', episode_count: 1, status: 'finished' },
				'x'
			)
		).toEqual({ title: 'An OVA', single: true });
	});

	it("falls back to the play's title when the show's record is not at hand or has none", () => {
		expect(showNameOf(null, 'Frieren')).toEqual(frieren);
		expect(showNameOf({ canonical_title: '' }, 'Frieren')).toEqual(frieren);
	});
});
