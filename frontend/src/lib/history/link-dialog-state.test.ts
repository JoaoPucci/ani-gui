// @vitest-environment happy-dom
// The change-show picker's decisions: where focus goes as it opens,
// as a show is picked, on Back and on close, and what each candidate
// row and the list say.

import { afterEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import type { LinkCandidate } from '$lib/api';
import {
	candidateMeta,
	createDialogFocus,
	listBody,
	listStatus,
	switchHint
} from './link-dialog-state';
import { episodeWarning } from './link-warning';
import { m } from '$lib/paraglide/messages';
import { subtypeLabel } from '$lib/search/subtype-label';

afterEach(() => {
	document.body.innerHTML = '';
});

const button = () => {
	const b = document.createElement('button');
	document.body.append(b);
	return b;
};

const candidate = (over: Partial<KitsuAnimeRef> = {}): LinkCandidate => ({
	ref: {
		id: '1',
		canonical_title: 'Show',
		start_date: '2000-04-01',
		subtype: 'OVA',
		episode_count: 13,
		...over
	} as KitsuAnimeRef,
	current: false,
	warnings: []
});

describe('the picker opening', () => {
	it('remembers what had focus once per opening, never the page itself', () => {
		const focus = createDialogFocus();
		const pill = button();
		const other = button();
		focus.opened(pill, document.body);
		// Still open: what has focus now is inside the dialog, not its opener.
		focus.opened(other, document.body);
		expect(focus.closed()).toBe(pill);

		focus.opened(document.body, document.body);
		expect(focus.closed()).toBeNull();
	});
});

describe('the picker closing', () => {
	it("gives focus back to the opener while it is in the document, else to the surface's fallback", () => {
		const focus = createDialogFocus();
		const card = button();
		const pill = button();
		focus.opened(pill, document.body);
		pill.remove();
		expect(focus.closed(() => card)).toBe(card);
	});

	it('does nothing when it was not open', () => {
		const focus = createDialogFocus();
		const card = button();
		expect(focus.closed(() => card)).toBeNull();
	});

	it('forgets the opener and the show picked, for the next opening', () => {
		const focus = createDialogFocus();
		focus.opened(button(), document.body);
		focus.focusFor('7');
		focus.closed();
		focus.opened(document.body, document.body);
		expect(focus.focusFor(null)).toEqual({ to: 'search' });
		expect(focus.closed()).toBeNull();
	});
});

describe('focus inside the picker', () => {
	it('is the search field while nothing was picked', () => {
		expect(createDialogFocus().focusFor(null)).toEqual({ to: 'search' });
	});

	it('is the Link button once a show is picked', () => {
		expect(createDialogFocus().focusFor('7')).toEqual({ to: 'confirm' });
	});

	it("is the picked show's row on Back", () => {
		const focus = createDialogFocus();
		focus.focusFor('7');
		expect(focus.focusFor(null)).toEqual({ to: 'row', id: '7' });
		// Another pick, then Back: that one's row.
		focus.focusFor('9');
		expect(focus.focusFor(null)).toEqual({ to: 'row', id: '9' });
	});

	it('Back lands on the last show picked, whatever was picked before it', () => {
		fc.assert(
			fc.property(fc.array(fc.option(fc.constantFrom('1', '2', '3'), { nil: null })), (steps) => {
				const focus = createDialogFocus();
				let last: string | null = null;
				for (const s of steps) {
					focus.focusFor(s);
					if (s !== null) last = s;
				}
				expect(focus.focusFor(null)).toEqual(
					last === null ? { to: 'search' } : { to: 'row', id: last }
				);
			})
		);
	});
});

describe("a candidate row's facts", () => {
	it('are its year, its format and its episode count, in that order', () => {
		expect(candidateMeta(candidate())).toEqual([
			{ text: '2000', num: true },
			{ text: subtypeLabel('OVA'), num: false },
			{ text: `13 ${m.search_card_eps_suffix({ count: 13 })}`, num: true }
		]);
	});

	it('leave out a year and a count nobody knows, never the format', () => {
		expect(candidateMeta(candidate({ start_date: null, episode_count: null }))).toEqual([
			{ text: subtypeLabel('OVA'), num: false }
		]);
	});
});

describe('what the list says to assistive tech', () => {
	it('is loading, failed, empty, or nothing once there are shows', () => {
		expect(listStatus(null, false)).toBe(m.detail_link_candidates_loading());
		expect(listStatus([], true)).toBe(m.detail_link_candidates_failed());
		expect(listStatus([], false)).toBe(m.detail_link_candidates_empty());
		expect(listStatus([candidate()], false)).toBe('');
	});
});

describe("the picker's words for a single-video work", () => {
	const movie = candidate({ subtype: 'movie', episode_count: 1 }).ref;
	const series = candidate({ subtype: 'TV', episode_count: 26 }).ref;

	it('name no episode of a work that has only one on the player, as the rest of it does', () => {
		expect(listBody({ playing: true, episode: '1', savedTitle: 'X', current: movie })).toBe(
			m.play_link_dialog_body_single({ title: 'X' })
		);
		// Home's card and the show page name the episode they offer, a
		// special's included: the picker says what they say.
		expect(listBody({ playing: false, episode: '2', savedTitle: 'X', current: movie })).toBe(
			m.detail_link_dialog_body({ episode: '2', title: 'X' })
		);
		expect(switchHint({ episode: '1', time: '0:14', to: movie })).toBe(
			m.play_link_switch_hint_single({ time: '0:14' })
		);
	});

	it('name the episode on a series, and while the show is not known yet', () => {
		for (const current of [series, null]) {
			expect(listBody({ playing: true, episode: '2', savedTitle: 'X', current })).toBe(
				m.play_link_dialog_body({ episode: '2', title: 'X' })
			);
			expect(listBody({ playing: false, episode: '2', savedTitle: 'X', current })).toBe(
				m.detail_link_dialog_body({ episode: '2', title: 'X' })
			);
		}
		expect(switchHint({ episode: '2', time: '0:14', to: series })).toBe(
			m.play_link_switch_hint({ episode: '2', time: '0:14' })
		);
	});
});

describe("the picker's words for a video that holds several episodes", () => {
	const series = candidate({ subtype: 'TV', episode_count: 26 }).ref;
	const movie = candidate({ subtype: 'movie', episode_count: 1 }).ref;

	it('name the episodes the video playing holds, on the player', () => {
		for (const current of [series, null]) {
			expect(
				listBody({ playing: true, episode: '2', savedTitle: 'X', current, range: '1–2' })
			).toBe(m.play_link_dialog_body_range({ range: '1–2', title: 'X' }));
		}
		expect(episodeWarning({ playing: true, episode: '2', count: '1', range: '1–2' })).toBe(
			m.play_link_warning_episodes({ range: '1–2', count: '1' })
		);
	});

	it('name the episode of a video of one, and nothing more of a single-video work', () => {
		expect(
			listBody({ playing: true, episode: '2', savedTitle: 'X', current: series, range: null })
		).toBe(m.play_link_dialog_body({ episode: '2', title: 'X' }));
		expect(
			listBody({ playing: true, episode: '1', savedTitle: 'X', current: movie, range: '1–2' })
		).toBe(m.play_link_dialog_body_single({ title: 'X' }));
		expect(episodeWarning({ playing: true, episode: '2', count: '1', range: null })).toBe(
			m.play_link_warning_episode({ episode: '2', count: '1' })
		);
	});

	it("name the video the card's episode starts off the player, as the player names the video playing", () => {
		expect(
			listBody({ playing: false, episode: '1', savedTitle: 'X', current: series, range: '1–2' })
		).toBe(m.detail_link_dialog_body_range({ range: '1–2', title: 'X' }));
		expect(episodeWarning({ playing: false, episode: '1', count: '1', range: '1–2' })).toBe(
			m.detail_link_warning_episodes({ range: '1–2', count: '1' })
		);
		// A card's episode alone is named as before.
		expect(
			listBody({ playing: false, episode: '2', savedTitle: 'X', current: series, range: null })
		).toBe(m.detail_link_dialog_body({ episode: '2', title: 'X' }));
		expect(episodeWarning({ playing: false, episode: '2', count: '1', range: null })).toBe(
			m.detail_link_warning_episode({ episode: '2', count: '1' })
		);
	});
});

describe("the switch step's line", () => {
	const series = candidate({ subtype: 'TV', episode_count: 26 }).ref;

	it('names the video of several the switch opens, at the time in it', () => {
		expect(switchHint({ episode: '2', time: '25:14', to: series, own: null, range: '1–2' })).toBe(
			m.play_link_switch_hint_range({ range: '1–2', time: '25:14' })
		);
		expect(
			switchHint({ episode: '2', time: '1:14', to: series, own: { episode: '2' }, range: '1–2' })
		).toBe(m.play_link_switch_hint_own_range({ range: '1–2' }));
	});

	it('says the pick picks up where the viewer left it, on the episode the backend opens', () => {
		expect(switchHint({ episode: '2', time: '1:14', to: series, own: { episode: '7' } })).toBe(
			m.play_link_switch_hint_own({ episode: '7' })
		);
	});

	it("names the card's episode and point when the pick is not further along", () => {
		expect(switchHint({ episode: '2', time: '1:14', to: series, own: null })).toBe(
			m.play_link_switch_hint({ episode: '2', time: '1:14' })
		);
	});

	it('says nothing while where the pick stands is being read', () => {
		expect(switchHint({ episode: '2', time: '1:14', to: series, own: 'pending' })).toBe('');
	});
});

describe("the picker's words off the player with no episode to name", () => {
	const series = candidate({ subtype: 'TV', episode_count: 26 }).ref;

	it('say where the history saved the row, without an episode', () => {
		// The backend could not say where the card's Continue goes: the
		// words name no episode rather than "at episode ." with none.
		expect(listBody({ playing: false, episode: '', savedTitle: 'X', current: series })).toBe(
			m.detail_link_dialog_body_no_episode({ title: 'X' })
		);
		expect(listBody({ playing: false, episode: '', savedTitle: 'X', current: null })).toBe(
			m.detail_link_dialog_body_no_episode({ title: 'X' })
		);
	});

	it('warn of a pick short of the history without naming an episode', () => {
		expect(episodeWarning({ playing: false, episode: '', count: '13', range: null })).toBe(
			m.detail_link_warning_episode_no_episode({ count: '13' })
		);
	});
});
