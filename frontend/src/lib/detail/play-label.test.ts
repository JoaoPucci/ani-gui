/**
 * Pure logic for the detail-page primary-action CTA label.
 *
 * isSingleVideo: detects "one-video" shows that should never read
 * "Play episode 1" — movies (always) and any entry whose
 * episode_count is 1 AND whose status is "finished" (excludes ongoing
 * TV that briefly reports a single aired episode, and an entry whose
 * count is only announced). The backend's `single_video` decides the
 * same; both are held to one table, tests/fixtures/single-video/.
 *
 * computePlayLabel: given the single-video flag, an optional resume
 * entry from the history file, and the defaultEpisode the play
 * button would dispatch to, returns a discriminated state the
 * Svelte derived value maps to one of five i18n message keys.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import {
	isSingleVideo,
	computePlayLabel,
	expectedPlayLabel,
	labelEpisode,
	type PlayLabelState
} from './play-label';

/** What the button reads with no label: a plain Play. */
const PLAIN: PlayLabelState = { kind: 'play' };

/** One vector of the table the backend's `single_video` is held to. */
interface SingleVideoVector {
	subtype: string | null;
	episodes: number | null;
	status: string | null;
	single: boolean;
}

const SHARED: SingleVideoVector[] = JSON.parse(
	readFileSync(
		path.resolve(
			path.dirname(fileURLToPath(import.meta.url)),
			'../../../../tests/fixtures/single-video/vectors.json'
		),
		'utf8'
	)
);

describe('isSingleVideo against the shared table', () => {
	it('is all there', () => {
		expect(SHARED.length).toBeGreaterThanOrEqual(500);
	});

	it.each(SHARED.map((v) => [v.subtype, v.episodes, v.status, v] as const))(
		'subtype %s, %s episodes, status %s',
		(_s, _e, _t, v) => {
			expect(isSingleVideo(v.subtype, v.episodes, v.status)).toBe(v.single);
			// A field the renderer reads off an absent show arrives as
			// `undefined`: the table's none covers that spelling too.
			expect(
				isSingleVideo(v.subtype ?? undefined, v.episodes ?? undefined, v.status ?? undefined)
			).toBe(v.single);
		}
	);
});

describe('isSingleVideo', () => {
	it('returns true for movies regardless of episode_count or status', () => {
		expect(isSingleVideo('movie', null, null)).toBe(true);
		expect(isSingleVideo('movie', 1, 'finished')).toBe(true);
		expect(isSingleVideo('movie', null, 'upcoming')).toBe(true);
		// A "currently airing" movie is a Kitsu oddity, but it is still
		// one video by definition.
		expect(isSingleVideo('movie', 1, 'current')).toBe(true);
	});

	it('returns true for OVA/special/ONA only when episode_count==1 AND status===finished', () => {
		// Only `finished` guarantees Kitsu's episodeCount is final.
		expect(isSingleVideo('OVA', 1, 'finished')).toBe(true);
		expect(isSingleVideo('special', 1, 'finished')).toBe(true);
		expect(isSingleVideo('ONA', 1, 'finished')).toBe(true);
	});

	it('returns false for pre-airing single-episode OVA/special/ONA (count not final)', () => {
		// upcoming / tba / unreleased describe pre-airing states where
		// Kitsu's episodeCount is an announcement, not a confirmed
		// total. A 12-episode OVA could be listed today with just one
		// announced episode; mis-labeling it as a single-video work
		// would be wrong. Better to default to multi-episode copy
		// ("Play episode 1") until status flips to `finished`.
		expect(isSingleVideo('OVA', 1, 'upcoming')).toBe(false);
		expect(isSingleVideo('special', 1, 'tba')).toBe(false);
		expect(isSingleVideo('ONA', 1, 'unreleased')).toBe(false);
	});

	it('returns false for an ongoing TV show that currently has one aired episode', () => {
		// The whole point of gating on status — without this guard,
		// a newly-premiering TV series would mis-label as "Watch".
		expect(isSingleVideo('TV', 1, 'current')).toBe(false);
	});

	it('returns false for OVA/special/ONA marked currently airing with one episode', () => {
		// Same false-positive guard, broader subtype net.
		expect(isSingleVideo('OVA', 1, 'current')).toBe(false);
		expect(isSingleVideo('special', 1, 'current')).toBe(false);
	});

	it('returns false for multi-episode shows', () => {
		expect(isSingleVideo('TV', 12, 'finished')).toBe(false);
		expect(isSingleVideo('OVA', 4, 'finished')).toBe(false);
		expect(isSingleVideo('special', 3, 'finished')).toBe(false);
	});

	it('returns false when episode_count is unknown and subtype is not movie', () => {
		// Ongoing shows often report episode_count as null. Only the
		// movie shortcut overrides that.
		expect(isSingleVideo('TV', null, 'current')).toBe(false);
		expect(isSingleVideo('OVA', null, 'current')).toBe(false);
		expect(isSingleVideo('special', null, 'finished')).toBe(false);
	});

	it('returns false when both subtype and episode_count are absent', () => {
		expect(isSingleVideo(null, null, null)).toBe(false);
		expect(isSingleVideo(undefined, undefined, undefined)).toBe(false);
	});

	it('returns false when episode_count==1 but status is missing or unrecognized', () => {
		// Only `finished` confirms the count is final. Null /
		// undefined / arbitrary strings all fall through to the
		// multi-episode default — better to read "Play episode 1" on
		// a movie with missing metadata than to mis-label a TV show
		// as a single-video work.
		expect(isSingleVideo('OVA', 1, null)).toBe(false);
		expect(isSingleVideo('special', 1, undefined)).toBe(false);
		expect(isSingleVideo('ONA', 1, null)).toBe(false);
		expect(isSingleVideo('TV', 1, null)).toBe(false);
		expect(isSingleVideo('OVA', 1, 'something-new')).toBe(false);
		expect(isSingleVideo('special', 1, '')).toBe(false);
	});
});

describe('computePlayLabel', () => {
	it('returns watch when single-video and no resume entry', () => {
		expect(computePlayLabel({ isSingleVideo: true, resumeEntry: null, defaultEpisode: 1 })).toEqual(
			{ kind: 'watch' }
		);
	});

	it('returns watch_again when single-video and a resume entry exists', () => {
		expect(
			computePlayLabel({
				isSingleVideo: true,
				resumeEntry: { ep_no: '1' },
				defaultEpisode: 1
			})
		).toEqual({ kind: 'watch_again' });
	});

	it('returns episode_one when multi-episode and no resume entry', () => {
		expect(
			computePlayLabel({ isSingleVideo: false, resumeEntry: null, defaultEpisode: 1 })
		).toEqual({ kind: 'episode_one' });
	});

	it('returns resume with defaultEpisode when multi-episode and continuing past the last watched ep', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '5' },
				defaultEpisode: 6
			})
		).toEqual({ kind: 'resume', episode: 6 });
	});

	it('returns replay when multi-episode and defaultEpisode equals the last watched ep (capped at episode_count)', () => {
		// User watched ep 12, the cap is 12 so defaultEpisode saturates at last.
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '12' },
				defaultEpisode: 12
			})
		).toEqual({ kind: 'replay', episode: 12 });
	});

	it('treats single-video as watch_again even when defaultEpisode would have triggered replay otherwise', () => {
		// Movie with resume entry: defaultEpisode saturates at 1 (cap=1),
		// last=1, so the multi-ep code path would say "replay". Single-
		// video override wins.
		expect(
			computePlayLabel({
				isSingleVideo: true,
				resumeEntry: { ep_no: '1' },
				defaultEpisode: 1
			})
		).toEqual({ kind: 'watch_again' });
	});
});

describe('computePlayLabel — an episode left part-way', () => {
	it('reads continue, not replay, for the last episode left part-way', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '12' },
				defaultEpisode: 12,
				leftPartWay: true
			})
		).toEqual({ kind: 'resume', episode: 12 });
	});

	it('reads continue for a mid-show episode left part-way', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '5' },
				defaultEpisode: 5,
				leftPartWay: true
			})
		).toEqual({ kind: 'resume', episode: 5 });
	});

	it('reads continue, not watch again, for a movie left part-way', () => {
		expect(
			computePlayLabel({
				isSingleVideo: true,
				resumeEntry: { ep_no: '1' },
				defaultEpisode: 1,
				leftPartWay: true
			})
		).toEqual({ kind: 'continue' });
	});
});

describe('computePlayLabel — a fractional extra in history', () => {
	it('reads a recap at the end of the list as one to replay', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '12.5' },
				defaultEpisode: 12.5
			})
		).toEqual({ kind: 'replay', episode: 12.5 });
	});

	it('does not read the whole episode below a recap as the recap', () => {
		// ep_no 7.5 read as 7 made "Continue · Episode 7" read as a
		// replay of the last watched episode.
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '7.5' },
				defaultEpisode: 7
			})
		).toEqual({ kind: 'resume', episode: 7 });
	});
});

describe('computePlayLabel — a range-shaped row', () => {
	it('reads "1-12" by its first episode', () => {
		expect(
			computePlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '1-12' }, defaultEpisode: 1 })
		).toEqual({ kind: 'replay', episode: 1 });
	});
});

describe('computePlayLabel — before the backend answers where Play goes', () => {
	// The episode is the backend's answer (`POST /api/availability/steps`):
	// until it is in, only the labels that name no episode are known.
	it('names no label for a multi-episode show with history', () => {
		expect(
			computePlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '5' }, defaultEpisode: null })
		).toBeNull();
	});

	it('still knows the labels that name no episode', () => {
		const at = (
			isSingleVideo: boolean,
			resumeEntry: { ep_no: string } | null,
			leftPartWay = false
		) => computePlayLabel({ isSingleVideo, resumeEntry, defaultEpisode: null, leftPartWay });
		expect(at(false, null)).toEqual({ kind: 'episode_one' });
		expect(at(true, null)).toEqual({ kind: 'watch' });
		expect(at(true, { ep_no: '1' })).toEqual({ kind: 'watch_again' });
		expect(at(true, { ep_no: '1' }, true)).toEqual({ kind: 'continue' });
	});
});

describe('labelEpisode', () => {
	it('is the episode a resume or a replay names', () => {
		expect(labelEpisode({ kind: 'resume', episode: 11 })).toBe(11);
		expect(labelEpisode({ kind: 'replay', episode: 4 })).toBe(4);
	});

	it('is the first for the labels that name none', () => {
		for (const kind of ['watch', 'watch_again', 'episode_one', 'continue'] as const) {
			expect(labelEpisode({ kind }), kind).toBe(1);
		}
	});

	it('is none while where Play goes is not known', () => {
		expect(labelEpisode({ kind: 'play' })).toBeNull();
		expect(labelEpisode({ kind: 'unchecked' })).toBeNull();
	});

	it('names what the computed label names, whatever the history', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.integer({ min: 1, max: 500 }), { nil: undefined }),
				fc.integer({ min: 1, max: 500 }),
				fc.boolean(),
				(single, last, next, partWay) => {
					const state = computePlayLabel({
						isSingleVideo: single,
						resumeEntry: last === undefined ? null : { ep_no: String(last) },
						defaultEpisode: next,
						leftPartWay: partWay
					});
					expect(state).not.toBeNull();
					const named = labelEpisode(state!);
					if (single || last === undefined) expect(named).toBe(1);
					else expect(named).toBe(next);
				}
			)
		);
	});
});

describe('computePlayLabel — a video that holds several episodes', () => {
	// The page's tiles keep 1 and 2 as one video: Play names it as one,
	// as the tile does.
	const unitLast = (episode: number) => (episode === 1 ? 2 : null);

	it('names the range where the episode Play opens starts the video', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '2' },
				defaultEpisode: 1,
				leftPartWay: true,
				unitLast
			})
		).toEqual({ kind: 'resume', episode: 1, range: '1–2' });
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '1' },
				defaultEpisode: 1,
				unitLast
			})
		).toEqual({ kind: 'replay', episode: 1, range: '1–2' });
	});

	it('names the episode alone where the video holds it alone, or nothing is read', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '2' },
				defaultEpisode: 3,
				unitLast
			})
		).toEqual({ kind: 'resume', episode: 3 });
		expect(
			computePlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '2' }, defaultEpisode: 1 })
		).toEqual({ kind: 'resume', episode: 1 });
	});

	it('names a range exactly when the video goes past its episode', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 50 }), fc.integer({ min: 0, max: 3 }), (ep, more) => {
				const state = computePlayLabel({
					isSingleVideo: false,
					resumeEntry: { ep_no: String(ep + 10) },
					defaultEpisode: ep,
					unitLast: (e) => (e === ep && more > 0 ? ep + more : null)
				});
				const range = state && 'range' in state ? state.range : undefined;
				expect(range).toBe(more > 0 ? `${ep}–${ep + more}` : undefined);
			})
		);
	});
});

describe('computePlayLabel — when the backend could not be asked', () => {
	it('says it could not check, for a multi-episode show with history', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '5' },
				defaultEpisode: null,
				unanswered: true
			})
		).toEqual({ kind: 'unchecked' });
	});

	it('names what is known without asking, and what an answer landed since says', () => {
		const at = (
			isSingleVideo: boolean,
			resumeEntry: { ep_no: string } | null,
			defaultEpisode: number | null
		) => computePlayLabel({ isSingleVideo, resumeEntry, defaultEpisode, unanswered: true });
		expect(at(false, null, null)).toEqual({ kind: 'episode_one' });
		expect(at(true, null, null)).toEqual({ kind: 'watch' });
		expect(at(true, { ep_no: '1' }, null)).toEqual({ kind: 'watch_again' });
		expect(at(false, { ep_no: '5' }, 6)).toEqual({ kind: 'resume', episode: 6 });
	});
});

describe('computePlayLabel — while where Play goes is not known', () => {
	it('reads nothing for a multi-episode show whose history row is still being read', () => {
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: null,
				defaultEpisode: null,
				historyUnread: true
			})
		).toBeNull();
		// Read, and none: a show never started.
		expect(
			computePlayLabel({
				isSingleVideo: false,
				resumeEntry: null,
				defaultEpisode: null,
				historyUnread: false
			})
		).toEqual({ kind: 'episode_one' });
	});

	it('never names episode 1 before the history row is read, nor after for a show with history', () => {
		// The row may land at any point of the sequence, and every
		// question may fail or be out.
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 500 }),
				fc.array(fc.boolean(), { maxLength: 6 }),
				fc.nat({ max: 6 }),
				(last, failures, readAt) => {
					failures.forEach((unanswered, i) => {
						const read = i >= readAt;
						// No label: the button reads a plain Play.
						const state =
							computePlayLabel({
								isSingleVideo: false,
								resumeEntry: read ? { ep_no: String(last) } : null,
								historyUnread: !read,
								defaultEpisode: null,
								unanswered
							}) ?? PLAIN;
						expect(['play', 'unchecked']).toContain(state.kind);
						expect(labelEpisode(state)).toBeNull();
					});
				}
			)
		);
	});

	it('never names episode 1 for a show with history before its answer, whatever was asked', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 500 }),
				fc.array(fc.boolean(), { maxLength: 6 }),
				(last, failures) => {
					for (const unanswered of failures) {
						const state =
							computePlayLabel({
								isSingleVideo: false,
								resumeEntry: { ep_no: String(last) },
								defaultEpisode: null,
								unanswered
							}) ?? PLAIN;
						expect(['play', 'unchecked']).toContain(state.kind);
						expect(labelEpisode(state)).toBeNull();
					}
				}
			)
		);
	});
});

describe('expectedPlayLabel', () => {
	it('names the episode after the last one watched', () => {
		expect(expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '8' } })).toEqual({
			kind: 'resume',
			episode: 9
		});
	});

	it('names the last one watched again where it was left part-way', () => {
		expect(
			expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '8' }, leftPartWay: true })
		).toEqual({ kind: 'resume', episode: 8 });
	});

	it('names nothing for a film, a show never started, or a row naming no episode', () => {
		expect(expectedPlayLabel({ isSingleVideo: true, resumeEntry: { ep_no: '1' } })).toBeNull();
		expect(expectedPlayLabel({ isSingleVideo: false, resumeEntry: null })).toBeNull();
		expect(expectedPlayLabel({ isSingleVideo: false, resumeEntry: undefined })).toBeNull();
		expect(expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '' } })).toBeNull();
	});

	it('names the last episode again once the show was watched to its count', () => {
		expect(
			expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '12' }, episodeCount: 12 })
		).toEqual({ kind: 'replay', episode: 12 });
		expect(
			expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '13' }, episodeCount: 12 })
		).toEqual({ kind: 'replay', episode: 13 });
		// Left part-way, it is the same episode either way.
		expect(
			expectedPlayLabel({
				isSingleVideo: false,
				resumeEntry: { ep_no: '12' },
				leftPartWay: true,
				episodeCount: 12
			})
		).toEqual({ kind: 'resume', episode: 12 });
		// A count not known names the next one.
		expect(
			expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '12' }, episodeCount: null })
		).toEqual({ kind: 'resume', episode: 13 });
	});

	it('names the whole episode after a fractional one watched', () => {
		expect(expectedPlayLabel({ isSingleVideo: false, resumeEntry: { ep_no: '12.5' } })).toEqual({
			kind: 'resume',
			episode: 13
		});
	});

	it('for any last episode watched and count, names the next one, that one where left part-way, or that one again once the count is reached', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 5000 }),
				fc.boolean(),
				fc.option(fc.integer({ min: 1, max: 5000 }), { nil: null }),
				(last, partWay, count) => {
					const done = count !== null && last >= count;
					expect(
						expectedPlayLabel({
							isSingleVideo: false,
							resumeEntry: { ep_no: String(last) },
							leftPartWay: partWay,
							episodeCount: count
						})
					).toEqual(
						partWay
							? { kind: 'resume', episode: last }
							: done
								? { kind: 'replay', episode: last }
								: { kind: 'resume', episode: last + 1 }
					);
				}
			)
		);
	});
});
