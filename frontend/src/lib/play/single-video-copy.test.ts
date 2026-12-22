// A show of one video (a film, a finished one-episode special) is not
// called an episode by any failure copy: the episode verdict, an
// episode that cannot be played now, one with no dub, the player's
// overlay for an episode past what plays, the check again that finds
// it still held, the no-dub notice and the dub slip. A show of
// episodes keeps its own copy.

import { describe, expect, it, vi } from 'vitest';

// Every message reads as its own key, so a case tells which message a
// surface chose even while two keys hold the same words.
vi.mock('$lib/paraglide/messages', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/paraglide/messages')>();
	const keyed = Object.fromEntries(Object.keys(real.m).map((key) => [key, () => key]));
	return { ...keyed, m: keyed };
});
import { m } from '$lib/paraglide/messages';
import { describePlayFailure } from './error-copy';
import { deadEndMessage } from './reload-offer';
import { dubSlipAria, dubSlipCopy } from './dub-caught';
import { dubSlipSaid } from './dub-slip';
import { dubNoneCopy } from './no-dub';
import { describeExternalLaunchFailure } from './external-launch-copy';
import { describeSyncplayLaunchFailure } from './syncplay-toast';
import { describeError } from './describe-error';
import { stillHeldNotice, unairedNotice } from '$lib/detail/held-copy';
import { playTrail } from './play-trail';
import { singleOf } from '$lib/detail/play-label';

const unavailable = { kind: 'episode_unavailable', key: 'error.play.episode_unavailable' };
const notNow = { kind: 'not_playable_now', key: 'error.play.not_playable_now' };
const noDub = { kind: 'no_dub', key: 'error.play.no_dub', sub_served: true };

describe('a play failure of a show of one video', () => {
	it('names no episode in the episode verdict, with or without the other audio', () => {
		expect(describePlayFailure(unavailable, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_episode_unavailable_single()
		);
		expect(describePlayFailure(unavailable, { otherAudio: false, single: true })).toBe(
			m.play_play_failure_episode_unavailable_single()
		);
		expect(describePlayFailure(unavailable, { otherAudio: true, single: true })).toBe(
			m.play_play_failure_episode_unavailable_try_other_audio_single()
		);
	});

	it('names no episode when it cannot be played now or has no dub', () => {
		expect(describePlayFailure(notNow, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_not_playable_now_single()
		);
		expect(describePlayFailure(noDub, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_no_dub_single()
		);
	});

	it('keeps the copy of a show of episodes when it is not one video', () => {
		for (const single of [false, undefined]) {
			expect(describePlayFailure(unavailable, { otherAudio: true, single })).toBe(
				m.play_play_failure_episode_unavailable_try_other_audio()
			);
			expect(describePlayFailure(notNow, { otherAudio: null, single })).toBe(
				m.backend_error_play_not_playable_now()
			);
			expect(describePlayFailure(noDub, { otherAudio: null, single })).toBe(
				m.backend_error_play_no_dub()
			);
		}
	});

	it('is worded the same through the external player and Syncplay', () => {
		expect(describeExternalLaunchFailure(unavailable, null, true)).toBe(
			m.play_play_failure_episode_unavailable_single()
		);
		expect(describeSyncplayLaunchFailure(notNow, null, true)).toBe(
			m.play_play_failure_not_playable_now_single()
		);
		expect(describeExternalLaunchFailure(unavailable, null)).toBe(
			m.play_play_failure_episode_unavailable()
		);
	});
});

describe('the rest of a play failure of a show of one video', () => {
	const serverFailed = { kind: 'stream_server_failed', key: 'error.play.stream_server_failed' };
	const noResults = { kind: 'no_results', key: 'error.search.no_results' };
	const invalidToken = { kind: 'invalid_token', key: 'error.stream.invalid_token' };
	const generic = { kind: 'something_else' };

	it('names no episode when its video server did not serve it', () => {
		expect(describePlayFailure(serverFailed, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_stream_server_failed_single()
		);
		expect(describePlayFailure(serverFailed, { otherAudio: null })).toBe(
			m.backend_error_play_stream_server_failed()
		);
	});

	it('names no episode when the catalogue misses it, unless the surface words that itself', () => {
		expect(describePlayFailure(noResults, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_no_results_single()
		);
		expect(describePlayFailure(noResults, { otherAudio: null })).toBe(
			m.play_play_failure_no_results()
		);
		expect(
			describePlayFailure(noResults, {
				otherAudio: null,
				single: true,
				noResults: m.detail_error_play_no_results
			})
		).toBe(m.detail_error_play_no_results());
	});

	it('names no episode when the source answers it does not have it', () => {
		const missing = { kind: 'upstream', status: 404, key: 'error.network.upstream' };
		expect(describePlayFailure(missing, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_no_results_single()
		);
		expect(describePlayFailure(missing, { otherAudio: null })).toBe(
			m.play_play_failure_no_results()
		);
	});

	it('names no episode when it could not start', () => {
		expect(describePlayFailure(generic, { otherAudio: null, single: true })).toBe(
			m.play_play_failure_generic_single()
		);
		expect(describePlayFailure(generic, { otherAudio: null })).toBe(m.play_play_failure_generic());
	});

	it("words a key's own sentence for a show of one video wherever it is described", () => {
		expect(describeError(invalidToken, { single: true })).toBe(
			m.play_play_failure_invalid_token_single()
		);
		expect(describeError(serverFailed, { single: true })).toBe(
			m.play_play_failure_stream_server_failed_single()
		);
		expect(describeError(notNow, { single: true })).toBe(
			m.play_play_failure_not_playable_now_single()
		);
		expect(describeError(noDub, { single: true })).toBe(m.play_play_failure_no_dub_single());
		expect(describeError(invalidToken)).toBe(m.backend_error_stream_invalid_token());
		expect(describeError(invalidToken, { single: false })).toBe(
			m.backend_error_stream_invalid_token()
		);
	});
});

describe('the player and the show page of a show of one video', () => {
	it("say the episode past what plays as the episode verdict's own copy", () => {
		expect(deadEndMessage('beyond-playable', 'sub', true, true)).toBe(
			m.play_play_failure_episode_unavailable_try_other_audio_single()
		);
		expect(deadEndMessage('beyond-playable', 'sub', null, true)).toBe(
			m.play_play_failure_episode_unavailable_single()
		);
		expect(deadEndMessage('beyond-playable', 'sub', null)).toBe(
			m.play_play_failure_episode_unavailable()
		);
	});

	it("title the show page's Watch for one not out yet without naming an episode", () => {
		expect(unairedNotice(true)).toBe(m.detail_ep_unaired_tooltip_single());
		expect(unairedNotice(false)).toBe(m.detail_ep_unaired_tooltip());
	});

	it("leave the player's trail at the show, with no episode after it", () => {
		const trail = (single: boolean) =>
			playTrail({ title: 'A Film', showHref: '/anime/43', episode: '1', single });
		expect(trail(true).map((crumb) => crumb.label)).toEqual([m.breadcrumb_home(), 'A Film']);
		expect(trail(false).map((crumb) => crumb.label)).toEqual([
			m.breadcrumb_home(),
			'A Film',
			m.play_head_title_episode_prefix({ episode: '1' })
		]);
	});

	it('say one not out yet without naming an episode', () => {
		expect(deadEndMessage('unaired', 'sub', null, true)).toBe(m.detail_ep_unaired_tooltip_single());
		expect(deadEndMessage('unaired', 'sub', null)).toBe(m.detail_ep_unaired_tooltip());
	});

	it('say a check again that finds it still held without naming an episode', () => {
		expect(stillHeldNotice(true, 1, null, true)).toBe(m.detail_ep_held_still_single());
		expect(stillHeldNotice(true, 1, null)).toBe(m.detail_ep_held_still({ episode: '1' }));
		expect(stillHeldNotice(false, 1, null, true)).toBe(m.detail_ep_recheck_still_gated());
	});

	it('give the no-dub notice its headline alone, naming no episode', () => {
		expect(dubNoneCopy(true)).toEqual({ headline: m.play_dub_none_headline_single(), body: null });
		expect(dubNoneCopy(false)).toEqual({
			headline: m.play_dub_none_headline(),
			body: m.play_dub_none_body()
		});
	});

	it('say the dub slip without naming an episode', () => {
		expect(dubSlipCopy('caught', true)?.text).toBe(m.play_dub_caught_single());
		expect(dubSlipCopy('looking', true)?.text).toBe(m.play_dub_caught_single());
		expect(dubSlipCopy('not_found', true)?.text).toBe(m.play_dub_caught_not_found_single());
		expect(dubSlipCopy('caught')?.text).toBe(m.play_dub_caught());
		expect(dubSlipSaid('caught', true)).toBe(m.play_dub_caught_single());
		expect(dubSlipAria(true)).toBe(m.play_dub_slip_aria_single());
		expect(dubSlipAria(false)).toBe(m.play_dub_slip_aria());
	});
});

describe('which show is one video', () => {
	it('reads a show as Kitsu describes it', () => {
		expect(singleOf({ subtype: 'movie', episode_count: null, status: 'current' })).toBe(true);
		expect(singleOf({ subtype: 'ONA', episode_count: 1, status: 'finished' })).toBe(true);
		expect(singleOf({ subtype: 'TV', episode_count: 12, status: 'finished' })).toBe(false);
		expect(singleOf(null)).toBe(false);
		expect(singleOf(undefined)).toBe(false);
	});
});
