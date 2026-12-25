// The show page's words for the video its Play opens: one episode, or
// a video of several named as one.

import { describe, expect, it } from 'vitest';
import { m } from '$lib/paraglide/messages';
import { playFailureHeadline, playLabelText } from './unit-words';

describe('playLabelText', () => {
	it('names a video of several by its range, and one episode by its number', () => {
		expect(playLabelText({ kind: 'resume', episode: 1, range: '1–2' })).toBe(
			m.detail_play_button_resume_range({ range: '1–2' })
		);
		expect(playLabelText({ kind: 'replay', episode: 1, range: '1–2' })).toBe(
			m.detail_play_button_replay_range({ range: '1–2' })
		);
		expect(playLabelText({ kind: 'resume', episode: 3 })).toBe(
			m.detail_play_button_resume({ episode: '3' })
		);
		expect(playLabelText({ kind: 'replay', episode: 3, range: null })).toBe(
			m.detail_play_button_replay({ episode: '3' })
		);
		expect(playLabelText({ kind: 'watch' })).toBe(m.detail_play_button_watch());
		expect(playLabelText({ kind: 'watch_again' })).toBe(m.detail_play_button_watch_again());
		expect(playLabelText({ kind: 'episode_one' })).toBe(m.detail_play_button_episode_one());
		expect(playLabelText({ kind: 'continue' })).toBe(m.detail_play_button_continue());
	});

	it('reads a plain Play, naming no episode, while where Play goes is not known', () => {
		expect(playLabelText({ kind: 'play' })).toBe(m.detail_play_button_play());
		expect(playLabelText({ kind: 'unchecked' })).toBe(m.detail_play_button_play());
	});

	it('reads in English as the tile does', () => {
		expect(playLabelText({ kind: 'resume', episode: 1, range: '1–2' })).toBe(
			'Continue · Episodes 1–2'
		);
	});
});

describe('playFailureHeadline', () => {
	it('names the video that failed as one where it holds several', () => {
		expect(playFailureHeadline(false, 1, 2)).toBe(
			m.detail_error_play_headline_range({ range: '1–2' })
		);
		expect(playFailureHeadline(false, 3, null)).toBe(
			m.detail_error_play_headline({ episode: '3' })
		);
		expect(playFailureHeadline(true, 1, 2)).toBe(m.detail_error_play_headline_single());
	});
});
