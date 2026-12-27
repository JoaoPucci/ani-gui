import { describe, expect, it, vi } from 'vitest';
import { makeStartResume, type ResumePlayArgs, type StartResumeDeps } from './start-resume';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { Steps, StepsAsk } from '$lib/availability/steps';
import { askFakeSteps } from '../../test/steps-fake';
function makeEntry(id: string, ep: string, title: string): HistoryEntry {
	return { id, ep_no: ep, title };
}

/** How the tracker write's notice names makeMatch('k1'): its title, a
 *  series. */
const TITLE_K1 = { title: 'Title k1', single: false };

function makeMatch(id: string, episodeCount: number | null): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		slug: `slug-${id}`,
		canonical_title: `Title ${id}`,
		titles: {},
		episode_count: episodeCount,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});
}

interface Harness {
	deps: StartResumeDeps;
	log: string[];
	busyLog: (string | null)[];
	counts: [string, number][];
	failures: [string, unknown, ResumePlayArgs][];
}

function makeHarness(overrides: Partial<StartResumeDeps> = {}): Harness {
	const log: string[] = [];
	const busyLog: (string | null)[] = [];
	const counts: [string, number][] = [];
	const failures: [string, unknown, ResumePlayArgs][] = [];
	const deps: StartResumeDeps = {
		isBusy: () => busyLog.at(-1) != null,
		onBusy: (id) => {
			busyLog.push(id);
			log.push(`busy:${id}`);
		},
		onProgress: () => {},
		onFailure: (title, e, args) => {
			failures.push([title, e, args]);
		},
		getSettings: vi
			.fn<NonNullable<StartResumeDeps['getSettings']>>()
			.mockImplementation(async () => {
				log.push('settings');
				return { mode: 'sub' as const };
			}),
		getPlayableCount: () => null,
		setPlayableCount: (id, c) => counts.push([id, c]),
		fetchInteractiveCount: vi
			.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
			.mockImplementation(async () => {
				log.push('interactive-count');
				return { count: 12, approximate: false };
			}),
		resolvePlay: vi
			.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
			.mockImplementation(async () => {
				log.push('resolve-play');
				return { session_id: 's1' };
			}),
		markWatched: vi.fn<NonNullable<StartResumeDeps['markWatched']>>().mockResolvedValue(undefined),
		syncTrackers: vi
			.fn<NonNullable<StartResumeDeps['syncTrackers']>>()
			.mockResolvedValue(undefined),
		navigateToSession: vi
			.fn<NonNullable<StartResumeDeps['navigateToSession']>>()
			.mockImplementation(async () => {
				log.push('nav-session');
			}),
		landed: vi.fn<NonNullable<StartResumeDeps['landed']>>().mockReturnValue(true),
		// Where Continue goes is the backend's (offer/steps.rs),
		// answered by its fake.
		steps: askFakeSteps,
		...overrides
	};
	return { deps, log, busyLog, counts, failures };
}

describe('makeStartResume (click orchestration)', () => {
	it('sequences busy -> settings -> interactive count -> play -> navigate', async () => {
		const h = makeHarness();
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '12', 'Show'), makeMatch('k1', 24), 24, false);

		expect(h.log).toEqual([
			'busy:k1',
			'settings',
			'interactive-count',
			'resolve-play',
			'nav-session'
		]);
		// Replay at the live cap: watched 12, live count 12 → episode 12.
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 12, mode: 'sub' }),
			expect.any(Function)
		);
		expect(h.counts).toEqual([['h1', 12]]);
		// Busy stays set on success — navigation unmounts the page.
		expect(h.busyLog).toEqual(['k1']);
	});

	it('ignores a click while another resume is busy', async () => {
		const h = makeHarness({ isBusy: () => true });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.log).toEqual([]);
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
	});

	it('skips the interactive lookup when the probed cap is already in', async () => {
		const h = makeHarness({ getPlayableCount: () => 12 });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.fetchInteractiveCount).not.toHaveBeenCalled();
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('always resolves the episode: there is no player left behind to take back', async () => {
		// Leaving the play page unloads its video, so a click on the
		// episode just left resolves it like any other and the page
		// resumes from where it was left.
		const h = makeHarness();
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledTimes(1);
		expect(h.deps.navigateToSession).toHaveBeenCalledTimes(1);
	});

	it('fires markWatched and tracker sync on success', async () => {
		const h = makeHarness();
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		// Named for the notice of a watch the history did not take.
		expect(h.deps.markWatched).toHaveBeenCalledWith(expect.objectContaining({ episode: 6 }), {
			key: 'k1',
			show: TITLE_K1,
			episode: 6
		});
		expect(h.deps.syncTrackers).toHaveBeenCalledWith('k1', 6, 12, true, TITLE_K1);
	});

	it('writes nothing to the trackers for an episode the session could not verify', async () => {
		const h = makeHarness({
			resolvePlay: vi.fn<NonNullable<StartResumeDeps['resolvePlay']>>().mockResolvedValue({
				session_id: 's1',
				episode: '13',
				episode_unverified: true
			})
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '12', 'Show'), makeMatch('k1', 14), 12, true);
		expect(h.deps.markWatched).toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
	});

	it('a failed play resolution clears busy and reports the failure', async () => {
		const h = makeHarness({
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockRejectedValue(new Error('no sources'))
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.busyLog).toEqual(['k1', null]);
		expect(h.failures).toEqual([
			[
				'Title k1',
				expect.any(Error),
				// What the failed play asked for, so the page can look up
				// the other audio of the same show and episode.
				expect.objectContaining({
					episode: 6,
					mode: 'sub',
					match: expect.objectContaining({ id: 'k1' })
				})
			]
		]);
		expect(h.deps.navigateToSession).not.toHaveBeenCalled();
	});

	it('stays busy while the failure surface words its message', async () => {
		// The page looks the other audio up before it shows the
		// failure. Clearing busy first left a window with neither the
		// loading state nor the failure on screen, in which a second
		// click could start a play the late message then covered.
		let release!: () => void;
		const worded = new Promise<void>((r) => (release = r));
		const h = makeHarness({
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockRejectedValue(new Error('no sources')),
			onFailure: () => worded
		});
		const start = makeStartResume(h.deps);
		const done = start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		await vi.waitFor(() => expect(h.deps.resolvePlay).toHaveBeenCalled());
		await Promise.resolve();
		await Promise.resolve();
		expect(h.busyLog, 'busy holds until the message is worded').toEqual(['k1']);
		expect(h.deps.isBusy()).toBe(true);
		release();
		await done;
		expect(h.busyLog).toEqual(['k1', null]);
	});

	it('a countless interactive lookup writes no cap and falls back to the Kitsu count', async () => {
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockRejectedValue(new Error('down'))
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.counts).toEqual([]);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('does nothing for a match without a canonical title', async () => {
		const match = makeMatch('k1', 12);
		(match as { canonical_title: string | null }).canonical_title = null;
		const h = makeHarness();
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), match, 12, true);
		expect(h.log).toEqual([]);
	});
});

describe('makeStartResume — progress and best-effort fan-out', () => {
	it('forwards resolution progress labels to the page', async () => {
		const labels: (string | null)[] = [];
		const h = makeHarness({
			onProgress: (l) => labels.push(l),
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockImplementation(async (_args, onProgress) => {
					onProgress('searching…');
					onProgress('provider ✓');
					return { session_id: 's1' };
				})
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		// null on entry (clearing the previous run), then each label.
		expect(labels).toEqual([null, 'searching…', 'provider ✓']);
	});

	it('still navigates when the watched-history write fails', async () => {
		// markWatched is best-effort: the episode is already resolved
		// and the user is owed the player regardless.
		const h = makeHarness({
			markWatched: vi
				.fn<NonNullable<StartResumeDeps['markWatched']>>()
				.mockRejectedValue(new Error('hsts locked'))
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		await Promise.resolve();
		expect(h.deps.navigateToSession).toHaveBeenCalled();
		expect(h.failures).toEqual([]);
	});

	it('still navigates when the tracker sync fails', async () => {
		const h = makeHarness({
			syncTrackers: vi
				.fn<NonNullable<StartResumeDeps['syncTrackers']>>()
				.mockRejectedValue(new Error('anilist 503'))
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		await Promise.resolve();
		expect(h.deps.navigateToSession).toHaveBeenCalled();
		expect(h.failures).toEqual([]);
	});

	it('opens a guessed match as a guess: no id recorded, no tracker write', async () => {
		const h = makeHarness({ isGuess: (id) => id === 'h1' });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);

		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true, row: 'h1' }),
			expect.any(Function)
		);
		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true }),
			expect.anything()
		);
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			{ session_id: 's1' },
			6,
			true,
			'h1',
			false,
			'sub'
		);
	});

	it("names the card's row on a play no guess opened, so the backend keeps the line's show", async () => {
		// Codex review: a link landing while the resume awaited its cap
		// rematches the row; the resume still names the old show, and with
		// the card's row the backend keeps the correction.
		const h = makeHarness({ isGuess: () => false });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: false, cardRow: 'h1' }),
			expect.any(Function)
		);
		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ cardRow: 'h1' }),
			expect.anything()
		);
	});

	it('records no id and writes no tracker for a play the backend kept off its line', async () => {
		const h = makeHarness({
			isGuess: () => false,
			resolvePlay: vi.fn().mockResolvedValue({ session_id: 's1', line_kept: true })
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true }),
			expect.anything()
		);
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
	});

	it("records a guess whose play landed on the card's own listing, and writes the trackers", async () => {
		const h = makeHarness({
			isGuess: (id) => id === 'h1',
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockResolvedValue({ session_id: 's1', own_listing: true })
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);

		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ guess: false, episode: 6 }),
			expect.anything()
		);
		expect(h.deps.syncTrackers).toHaveBeenCalledWith('k1', 6, 12, true, TITLE_K1);
	});

	it('records the guess but writes no tracker for an episode the session could not verify', async () => {
		const h = makeHarness({
			isGuess: (id) => id === 'h1',
			resolvePlay: vi
				.fn()
				.mockResolvedValue({ session_id: 's1', own_listing: true, episode_unverified: true })
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);

		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ guess: false }),
			expect.anything()
		);
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
	});

	it("opens a card that stands for the line clicked as a guess of that line, from the shown row's progress", async () => {
		// JoJo: the card shows the 2012 listing's row, which a guessed play
		// of the 2000 card wrote, and stands for the 2000 card's line.
		const h = makeHarness({ isGuess: (id) => id === 'h-card' });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h-played', '5', 'Show'), makeMatch('k1', 12), 12, true, 'h-card');

		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true, row: 'h-card', episode: 6 }),
			expect.any(Function)
		);
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			{ session_id: 's1' },
			6,
			true,
			'h-card',
			false,
			'sub'
		);
		// The cap is the shown row's, as its progress is.
		expect(h.counts).toEqual([['h-played', 12]]);
	});

	it('opens a trusted match as the show itself', async () => {
		const h = makeHarness({ isGuess: () => false });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);

		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: false }),
			expect.any(Function)
		);
		// Only a guess names its card's row on the play.
		expect(vi.mocked(h.deps.resolvePlay).mock.calls[0][0].row).toBeUndefined();
		expect(h.deps.syncTrackers).toHaveBeenCalledWith('k1', 6, 12, true, TITLE_K1);
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			{ session_id: 's1' },
			6,
			false,
			'h1',
			false,
			'sub'
		);
	});
});

describe("makeStartResume — the episode is the backend's", () => {
	/** A steps route answering `episode` for Continue, whatever it is asked. */
	function answering(episode: number) {
		return vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map(() => ({ resume: { episode }, download: { from: 1, to: 10 } }))
		);
	}

	it('plays the episode the backend answers for the row as it reads now', async () => {
		const steps = answering(9);
		const h = makeHarness({ getPlayableCount: () => 12, steps });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
		expect(steps).toHaveBeenCalledWith([
			{ cap: 12, last_watched: 5, left_part_way: false, kitsu_id: 'k1', mode: 'sub' }
		]);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 9 }),
			expect.any(Function)
		);
	});

	it('asks with the cap the card draws with, past a gap and through the episodes held back', async () => {
		const steps = vi.fn(askFakeSteps);
		const h = makeHarness({
			getPlayableCount: () => 4,
			stepsCap: (kitsuId, cap) => (kitsuId === 'k1' && cap === 4 ? 12 : cap),
			steps
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '6', 'Show'), makeMatch('k1', 24), 24, false);
		expect(steps).toHaveBeenCalledWith([
			{ cap: 12, last_watched: 6, left_part_way: false, kitsu_id: 'k1', mode: 'sub' }
		]);
		// The count settled is still the one recorded.
		expect(h.counts).toEqual([['h1', 4]]);
	});

	it('plays in the audio the click asked for, as the subtitles for an episode with no dub', async () => {
		const steps = vi.fn(askFakeSteps);
		const h = makeHarness({
			getPlayableCount: () => 12,
			getSettings: async () => ({ mode: 'dub' as const }),
			steps
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false, null, 'sub');
		expect(steps).toHaveBeenCalledWith([expect.objectContaining({ mode: 'sub' })]);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'sub', episode: 6 }),
			expect.any(Function)
		);
		// The player is told the episode plays with subtitles in place of
		// the show's audio.
		expect(vi.mocked(h.deps.navigateToSession).mock.calls[0]?.[5]).toBe(true);
	});

	it("tells the player the show's audio the click played in, the subtitles taken for an episode with no dub aside", async () => {
		// The player keeps that audio for the session, whatever its own
		// read of the Settings says, or when it fails.
		for (const [settings, own, subbed, expected] of [
			['dub', undefined, undefined, 'dub'],
			['sub', undefined, undefined, 'sub'],
			['sub', 'dub', undefined, 'dub'],
			['dub', undefined, 'sub', 'dub'],
			['dub', 'sub', 'sub', 'sub']
		] as const) {
			const h = makeHarness({
				getPlayableCount: () => 12,
				getSettings: async () => ({ mode: settings }),
				modeFor: (_id, fallback) => own ?? fallback
			});
			const start = makeStartResume(h.deps);
			await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false, null, subbed);
			const call = vi.mocked(h.deps.navigateToSession).mock.calls[0];
			expect(call?.[5]).toBe(subbed === 'sub');
			expect(call?.[6]).toBe(expected);
		}
	});

	it("names no show audio when the settings could not be read, but the show's own", async () => {
		// The Sub a click plays then is nobody's choice: the player reads
		// the settings for itself.
		for (const [own, expected] of [
			[undefined, undefined],
			['dub', 'dub'],
			['sub', 'sub']
		] as const) {
			const h = makeHarness({
				getPlayableCount: () => 12,
				getSettings: async () => ({ mode: 'sub' as const, read: false }),
				modeFor: (_id, fallback) => own ?? fallback
			});
			const start = makeStartResume(h.deps);
			await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
			expect(h.deps.resolvePlay).toHaveBeenCalledWith(
				expect.objectContaining({ mode: own ?? 'sub' }),
				expect.any(Function)
			);
			expect(vi.mocked(h.deps.navigateToSession).mock.calls[0]?.[6]).toBe(expected);
		}
	});

	it("keeps nothing for the card from a click asked in another audio than the card's", async () => {
		// The subtitles taken for an episode with no dub: what they answer
		// says nothing of the dub the card asks in.
		const h = makeHarness({
			getSettings: async () => ({ mode: 'dub' as const })
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false, null, 'sub');
		expect(h.deps.fetchInteractiveCount).toHaveBeenCalledWith(
			expect.anything(),
			'sub',
			false,
			expect.any(AbortSignal)
		);
		expect(h.counts).toEqual([]);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'sub' }),
			expect.any(Function)
		);

		// The subtitles asked for a show whose audio is the subtitles are
		// its own: kept as any click's.
		const own = makeHarness();
		await makeStartResume(own.deps)(
			makeEntry('h1', '5', 'Show'),
			makeMatch('k1', 24),
			24,
			false,
			null,
			'sub'
		);
		expect(own.deps.fetchInteractiveCount).toHaveBeenCalledWith(
			expect.anything(),
			'sub',
			true,
			expect.any(AbortSignal)
		);
		expect(own.counts).toEqual([['h1', 12]]);
	});

	it("asks with Kitsu's count when no cap was measured, and with the row left part-way", async () => {
		const steps = vi.fn(askFakeSteps);
		const h = makeHarness({
			fetchInteractiveCount: async () => ({ count: null, approximate: false }),
			leftPartWay: (_k, ep) => ep === 5,
			steps
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
		expect(steps).toHaveBeenCalledWith([
			{ cap: 24, last_watched: 5, left_part_way: true, kitsu_id: 'k1', mode: 'sub' }
		]);
	});

	it("names the show's copy, as its play names it", async () => {
		const steps = vi.fn(askFakeSteps);
		const h = makeHarness({
			getPlayableCount: () => 12,
			steps,
			versionOf: (id) => (id === 'k1' ? 'uncensored' : undefined)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 24), 24, false);
		expect(steps).toHaveBeenCalledWith([
			{
				cap: 12,
				last_watched: 5,
				left_part_way: false,
				kitsu_id: 'k1',
				mode: 'sub',
				version: 'uncensored'
			}
		]);
	});

	it('asks about a row with no episode as one with no history', async () => {
		const steps = vi.fn(askFakeSteps);
		const h = makeHarness({ getPlayableCount: () => 12, steps });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', 'abc', 'Show'), makeMatch('k1', 12), 12, false);
		expect(steps).toHaveBeenCalledWith([
			{ cap: 12, last_watched: null, left_part_way: false, kitsu_id: 'k1', mode: 'sub' }
		]);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 1 }),
			expect.any(Function)
		);
	});

	it('opens a place kept inside a file of two episodes where the later one begins', async () => {
		// Gintama's first file holds episodes 1 and 2; the row says 2,
		// left part-way.
		const steps = vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map(() => ({
					resume: { episode: 1 },
					resume_at: 1440,
					download: { from: 1, to: 10 }
				}))
		);
		const openInside = vi.fn();
		const order: string[] = [];
		openInside.mockImplementation(() => order.push('opened'));
		const h = makeHarness({
			getPlayableCount: () => 12,
			leftPartWay: (_k, ep) => ep === 2,
			steps,
			openInside,
			markStarted: () => void order.push('started')
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '2', 'Gintama'), makeMatch('k1', 12), 12, false);
		expect(openInside).toHaveBeenCalledWith('k1', 2, {
			resume: { episode: 1 },
			resume_at: 1440,
			download: { from: 1, to: 10 }
		});
		expect(order).toEqual(['opened', 'started']);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 1 }),
			expect.any(Function)
		);
	});

	it("asks the file's play with the later episode whose place it opens", async () => {
		// The place is in 2, inside the file of 1 Continue expects: the
		// backend plays 2 instead when the file served holds 1 alone.
		const steps = vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map(() => ({
					resume: { episode: 1 },
					resume_at: 1440,
					download: { from: 1, to: 10 }
				}))
		);
		const placed = makeHarness({
			getPlayableCount: () => 12,
			leftPartWay: (_k, ep) => ep === 2,
			steps,
			openInside: () => 2
		});
		await makeStartResume(placed.deps)(
			makeEntry('h1', '2', 'Gintama'),
			makeMatch('k1', 12),
			12,
			false
		);
		expect(placed.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 1, place: 2 }),
			expect.any(Function)
		);
		for (const opened of [null, 1, true]) {
			const plain = makeHarness({
				getPlayableCount: () => 12,
				leftPartWay: (_k, ep) => ep === 2,
				steps,
				openInside: () => opened
			});
			await makeStartResume(plain.deps)(
				makeEntry('h1', '2', 'Gintama'),
				makeMatch('k1', 12),
				12,
				false
			);
			expect(vi.mocked(plain.deps.resolvePlay).mock.calls[0][0]).not.toHaveProperty('place');
		}
	});

	it('plays nothing, and frees the card, when the backend cannot be asked', async () => {
		const h = makeHarness({
			getPlayableCount: () => 12,
			steps: async () => {
				throw new Error('sidecar gone');
			}
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
		expect(h.busyLog.at(-1)).toBeNull();
	});

	it('says it could not check once the card is free again, when the backend cannot be asked', async () => {
		const said: (string | null | undefined)[] = [];
		const h = makeHarness({
			getPlayableCount: () => 12,
			steps: async () => {
				throw new Error('sidecar gone');
			}
		});
		h.deps.onUnanswered = () => said.push(h.busyLog.at(-1));
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		// Said once, with the card already free to be clicked again.
		expect(said).toEqual([null]);
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
	});

	it('says nothing when the viewer moved on while the backend was asked', async () => {
		const onUnanswered = vi.fn();
		let here = true;
		const h = makeHarness({
			getPlayableCount: () => 12,
			claimNavigation: () => () => here,
			onUnanswered,
			steps: async () => {
				here = false;
				throw new Error('sidecar gone');
			}
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(onUnanswered).not.toHaveBeenCalled();
		expect(h.busyLog.at(-1)).toBeNull();
	});
});

describe('makeStartResume — an episode left part-way', () => {
	it('goes back to the last watched episode when it was left part-way', async () => {
		const leftPartWay = vi.fn<NonNullable<StartResumeDeps['leftPartWay']>>(
			(kitsuId: string, ep: number) => kitsuId === 'k1' && ep === 5
		);
		const h = makeHarness({ getPlayableCount: () => 12, leftPartWay });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			{ session_id: 's1' },
			5,
			false,
			'h1',
			false,
			'sub'
		);
	});

	it('goes on to the next episode when only an older one was left part-way', async () => {
		const h = makeHarness({
			getPlayableCount: () => 12,
			leftPartWay: (_k, ep) => ep === 4
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it("goes back to a series' last episode left part-way", async () => {
		const h = makeHarness({ getPlayableCount: () => 12, leftPartWay: () => true });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '12', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 12 }),
			expect.any(Function)
		);
	});
});

describe('makeStartResume — the episode is marked started before its watch is recorded', () => {
	// The episode is marked started as it is chosen (a local position,
	// not a record): a click that never reaches the player — navigation
	// cancelled, the app closed — records no watch.
	it('marks the episode it is about to play started before resolving it', async () => {
		const h = makeHarness({
			getPlayableCount: () => 12,
			markStarted: (k, ep) => h.log.push(`started:${k}:${ep}`)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.log).toEqual(['busy:k1', 'settings', 'started:k1:6', 'resolve-play', 'nav-session']);
	});

	it("marks it for the card's history row, which the session carries on", async () => {
		// The positions the session writes are the row's: a removed card
		// forgets them even after its guessed match is corrected.
		const h = makeHarness({
			getPlayableCount: () => 12,
			isGuess: () => true,
			markStarted: (k, ep, row) => h.log.push(`started:${k}:${ep}:${row}`)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.log).toContain('started:k1:6:h1');
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			{ session_id: 's1' },
			6,
			true,
			'h1',
			false,
			'sub'
		);
	});
});

describe('makeStartResume — a fractional extra in history', () => {
	it('goes on from a recap to the whole episode after it', async () => {
		const h = makeHarness();
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '7.5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 8 }),
			expect.anything()
		);
	});

	it('goes back to a recap left part-way', async () => {
		const asked: number[] = [];
		const h = makeHarness({
			leftPartWay: (_id, episode) => {
				asked.push(episode);
				return episode === 7.5;
			}
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '7.5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(asked).toContain(7.5);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 7.5 }),
			expect.anything()
		);
	});
});

describe('makeStartResume — a range-shaped row', () => {
	it('reads "1-12" by its first episode and plays 2', async () => {
		const h = makeHarness();
		await makeStartResume(h.deps)(makeEntry('h1', '1-12', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 2 }),
			expect.anything()
		);
	});
});

describe('makeStartResume (the row as it reads now)', () => {
	it('resumes from what the row reads as once the cap is settled, not what the card read', async () => {
		// The card read "24.5" when the page loaded — a stitched recap
		// numbered as an earlier version numbered it. The cap lookup
		// pays for the listing that puts it right; asked after it, the
		// row reads "12.5", and Continue goes on to 13, not to 25.
		const log: string[] = [];
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockImplementation(async () => {
					log.push('interactive-count');
					return { count: 36, approximate: false };
				}),
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockImplementation(async () => {
					log.push('current-number');
					return { ep_no: '12.5', former_ep_no: '24.5' };
				})
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '24.5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(log).toEqual(['interactive-count', 'current-number']);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 13 }),
			expect.any(Function)
		);
	});

	it('goes back to the row left part-way under the number it had before', async () => {
		// The recap was left part-way when it was "24.5": its position
		// moves to "12.5" before Continue asks whether it was.
		const kept = new Set(['k1:24.5']);
		const h = makeHarness({
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockResolvedValue({ ep_no: '12.5', former_ep_no: '24.5' }),
			movePosition: vi
				.fn<NonNullable<StartResumeDeps['movePosition']>>()
				.mockImplementation((id: string, from: number, to: number) => {
					if (kept.delete(`${id}:${from}`)) kept.add(`${id}:${to}`);
				}),
			leftPartWay: (id, ep) => kept.has(`${id}:${ep}`)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '24.5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.movePosition).toHaveBeenCalledWith('k1', 24.5, 12.5);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 12.5 }),
			expect.any(Function)
		);
	});

	it('resumes from what the card read when the row cannot be asked', async () => {
		const h = makeHarness({
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockRejectedValue(new Error('offline'))
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('opens the session on the episode it plays, and syncs that', async () => {
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockResolvedValue({ count: 36, approximate: false }),
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockResolvedValue({ session_id: 's1', episode: '12.5' }),
			followPlayed: vi.fn<NonNullable<StartResumeDeps['followPlayed']>>().mockReturnValue(12.5)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '24', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.followPlayed).toHaveBeenCalledWith(
			'k1',
			expect.objectContaining({ episode: '12.5' }),
			25
		);
		expect(h.deps.navigateToSession).toHaveBeenCalledWith(
			'k1',
			expect.anything(),
			12.5,
			false,
			'h1',
			false,
			'sub'
		);
		expect(h.deps.syncTrackers).toHaveBeenCalledWith('k1', 12.5, 36, false, TITLE_K1);
	});
});

describe('makeStartResume (no listing behind the cap)', () => {
	it('warms the row it resumes from when nothing measured the cap, then reads it again', async () => {
		// The probe never answered and the cap lookup failed: no listing
		// has put the row right. Warming the row's own episode pays for
		// one, and the row then reads as it is.
		let warmed = false;
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockRejectedValue(new Error('offline')),
			currentNumber: vi
				.fn()
				.mockImplementation(async () =>
					warmed ? { ep_no: '12.5', former_ep_no: '24.5' } : { ep_no: '24.5' }
				),
			warm: vi.fn<NonNullable<StartResumeDeps['warm']>>().mockImplementation(async () => {
				warmed = true;
			})
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '24.5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.warm).toHaveBeenCalledWith(expect.objectContaining({ episode: 24.5 }));
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 13 }),
			expect.any(Function)
		);
	});

	it('warms nothing when a lookup measured the cap or the row is a whole episode', async () => {
		const measured = makeHarness({
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockResolvedValue({ ep_no: '24.5' }),
			warm: vi.fn<NonNullable<StartResumeDeps['warm']>>().mockResolvedValue(undefined)
		});
		await makeStartResume(measured.deps)(
			makeEntry('h1', '24.5', 'Show'),
			makeMatch('k1', 36),
			36,
			false
		);
		expect(measured.deps.warm).not.toHaveBeenCalled();
		const whole = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockRejectedValue(new Error('offline')),
			warm: vi.fn<NonNullable<StartResumeDeps['warm']>>().mockResolvedValue(undefined)
		});
		await makeStartResume(whole.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(whole.deps.warm).not.toHaveBeenCalled();
	});

	it('resumes from what it read when the warm fails', async () => {
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockRejectedValue(new Error('offline')),
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockResolvedValue({ ep_no: '24.5' }),
			warm: vi.fn<NonNullable<StartResumeDeps['warm']>>().mockRejectedValue(new Error('offline'))
		});
		await makeStartResume(h.deps)(makeEntry('h1', '24.5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 25 }),
			expect.any(Function)
		);
	});
});

describe('makeStartResume (what the watch records)', () => {
	it('marks watched the episode the session plays', async () => {
		// The resolution the play left is kept under the episode it
		// played; a mark-watched for the request would find none.
		const h = makeHarness({
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockResolvedValue({ count: 36, approximate: false }),
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockResolvedValue({ session_id: 's1', episode: '12.5' }),
			followPlayed: vi.fn<NonNullable<StartResumeDeps['followPlayed']>>().mockReturnValue(12.5)
		});
		await makeStartResume(h.deps)(makeEntry('h1', '24', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 12.5 }),
			expect.anything()
		);
	});
});

// A click awaits its settings, its cap and its session before it
// navigates, and the viewer can move on meanwhile — Back, another
// link. Navigating then would pull them into the player from
// wherever they went.
describe('makeStartResume (after the viewer moved on)', () => {
	function claimed() {
		let holds = true;
		const claims: string[] = [];
		return {
			lapse: () => {
				holds = false;
			},
			claims,
			claimNavigation: () => {
				claims.push('claim');
				return () => holds;
			}
		};
	}

	it('claims navigation as the click starts, before anything is awaited', async () => {
		const c = claimed();
		const h = makeHarness({
			claimNavigation: () => {
				h.log.push('claim');
				return c.claimNavigation();
			}
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.log.indexOf('claim')).toBeLessThan(h.log.indexOf('settings'));
		expect(c.claims).toEqual(['claim']);
	});

	it('claims navigation and holds the card busy before its line is known, and plays as that line once it is', async () => {
		const c = claimed();
		let line!: (row: string) => void;
		const h = makeHarness({
			isGuess: (id) => id === 'h-card',
			claimNavigation: () => {
				h.log.push('claim');
				return c.claimNavigation();
			}
		});
		const started = makeStartResume(h.deps)(
			makeEntry('h-played', '5', 'Show'),
			makeMatch('k1', 12),
			12,
			true,
			new Promise<string>((r) => (line = r))
		);
		await Promise.resolve();
		// A second click meanwhile finds the card busy.
		expect(h.log).toEqual(['claim', 'busy:k1']);
		line('h-card');
		await started;
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true, row: 'h-card' }),
			expect.any(Function)
		);
	});

	it('opens no player once the claim lapsed, and lets the card go', async () => {
		const c = claimed();
		const h = makeHarness({
			claimNavigation: c.claimNavigation,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockImplementation(async () => {
					c.lapse();
					return { session_id: 's1' };
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.navigateToSession).not.toHaveBeenCalled();
		expect(h.busyLog).toEqual(['k1', null]);
	});

	it('records nothing once the claim lapsed while its session was on its way', async () => {
		// Only a play whose player opened is recorded: the viewer left
		// before it did, so the history stays as it was and no tracker
		// hears of it.
		const c = claimed();
		const h = makeHarness({
			claimNavigation: c.claimNavigation,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockImplementation(async () => {
					c.lapse();
					return { session_id: 's1' };
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
	});

	it('moves no kept position once the claim lapsed while its session was on its way', async () => {
		// Following the episode a session plays moves the positions kept
		// under the number it was asked by; a session no player opens on
		// is not followed, as the show page and the player leave theirs.
		const c = claimed();
		const h = makeHarness({
			claimNavigation: c.claimNavigation,
			followPlayed: vi.fn<NonNullable<StartResumeDeps['followPlayed']>>().mockReturnValue(12.5),
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockImplementation(async () => {
					c.lapse();
					return { session_id: 's1', episode: '12.5' };
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.followPlayed).not.toHaveBeenCalled();
	});

	it('shows no failure once the claim lapsed, and lets the card go', async () => {
		const c = claimed();
		const h = makeHarness({
			claimNavigation: c.claimNavigation,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockImplementation(async () => {
					c.lapse();
					throw new Error('no session');
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.failures).toEqual([]);
		expect(h.busyLog).toEqual(['k1', null]);
	});

	it('navigates as before while the claim holds', async () => {
		const c = claimed();
		const h = makeHarness({ claimNavigation: c.claimNavigation });
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.navigateToSession).toHaveBeenCalledTimes(1);
	});
});

describe('makeStartResume (moved on before the session was asked for)', () => {
	it('resolves nothing and marks nothing started once the claim lapsed', async () => {
		let holds = true;
		const markStarted = vi.fn<NonNullable<StartResumeDeps['markStarted']>>();
		const h = makeHarness({
			claimNavigation: () => () => holds,
			markStarted,
			getSettings: vi
				.fn<NonNullable<StartResumeDeps['getSettings']>>()
				.mockImplementation(async () => {
					holds = false;
					return { mode: 'sub' as const };
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
		expect(markStarted).not.toHaveBeenCalled();
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
		expect(h.deps.navigateToSession).not.toHaveBeenCalled();
		expect(h.failures).toEqual([]);
		expect(h.busyLog).toEqual(['k1', null]);
	});
});

describe('makeStartResume (moved on before its provider work)', () => {
	it('asks no interactive cap lookup once the claim lapsed during settings', async () => {
		let holds = true;
		const h = makeHarness({
			claimNavigation: () => () => holds,
			getSettings: vi
				.fn<NonNullable<StartResumeDeps['getSettings']>>()
				.mockImplementation(async () => {
					holds = false;
					return { mode: 'sub' as const };
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.fetchInteractiveCount).not.toHaveBeenCalled();
		expect(h.busyLog).toEqual(['k1', null]);
	});

	it('warms nothing once the claim lapsed while the row was read', async () => {
		// The cap is unmeasured and the row reads as a fractional
		// episode: the click would warm it to put the row right.
		let holds = true;
		const h = makeHarness({
			claimNavigation: () => () => holds,
			fetchInteractiveCount: vi
				.fn<NonNullable<StartResumeDeps['fetchInteractiveCount']>>()
				.mockRejectedValue(new Error('offline')),
			currentNumber: vi
				.fn<NonNullable<StartResumeDeps['currentNumber']>>()
				.mockImplementation(async () => {
					holds = false;
					return { ep_no: '24.5' };
				}),
			warm: vi.fn<NonNullable<StartResumeDeps['warm']>>().mockResolvedValue(undefined)
		});
		await makeStartResume(h.deps)(makeEntry('h1', '24.5', 'Show'), makeMatch('k1', 36), 36, false);
		expect(h.deps.warm).not.toHaveBeenCalled();
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
	});
});

describe('makeStartResume (moved on while a failure is worded)', () => {
	// The page words a failure after a cache lookup, and the viewer can
	// move on during it: the failure surface is told whether the click
	// still holds once its words are ready.
	it('hands the failure surface the click’s claim', async () => {
		let holds = true;
		let current: (() => boolean) | undefined;
		const h = makeHarness({
			claimNavigation: () => () => holds,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockRejectedValue(new Error('no session')),
			onFailure: (_title, _e, _args, isCurrent) => {
				current = isCurrent;
			}
		});
		await makeStartResume(h.deps)(makeEntry('h1', '3', 'Show'), makeMatch('k1', 24), 24, false);
		expect(current?.()).toBe(true);
		holds = false;
		expect(current?.()).toBe(false);
	});

	it('plays a card whose line could not be read from its own row, and tells the failure surface the line was not read', async () => {
		// Codex review: the row played is not known to be the line the
		// card stands for, so the failure must not offer to correct it.
		let unread: boolean | undefined;
		const h = makeHarness({
			isGuess: () => true,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockRejectedValue(new Error('no session')),
			onFailure: (_title, _e, _args, _isCurrent, lineUnread) => {
				unread = lineUnread;
			}
		});
		await makeStartResume(h.deps)(
			makeEntry('h1', '3', 'Show'),
			makeMatch('k1', 24),
			24,
			false,
			Promise.resolve(null)
		);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ guess: true, row: 'h1' }),
			expect.any(Function)
		);
		expect(unread).toBe(true);
	});

	it('tells the failure surface a line that was read was read', async () => {
		let unread: boolean | undefined;
		const h = makeHarness({
			isGuess: () => true,
			resolvePlay: vi
				.fn<NonNullable<StartResumeDeps['resolvePlay']>>()
				.mockRejectedValue(new Error('no session')),
			onFailure: (_title, _e, _args, _isCurrent, lineUnread) => {
				unread = lineUnread;
			}
		});
		await makeStartResume(h.deps)(
			makeEntry('h1', '3', 'Show'),
			makeMatch('k1', 24),
			24,
			false,
			Promise.resolve('h0')
		);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ row: 'h0' }),
			expect.any(Function)
		);
		expect(unread).toBe(false);
	});

	it("plays the clicked show in its own audio, the settings' mode the default", async () => {
		const h = makeHarness({
			modeFor: (kitsuId, fallback) => (kitsuId === 'k1' ? 'dub' : fallback)
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '12', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'dub' }),
			expect.any(Function)
		);
		expect(h.deps.fetchInteractiveCount).toHaveBeenCalledWith(
			expect.anything(),
			'dub',
			true,
			expect.any(AbortSignal)
		);

		const other = makeHarness({
			modeFor: (kitsuId, fallback) => (kitsuId === 'k1' ? 'dub' : fallback)
		});
		await makeStartResume(other.deps)(
			makeEntry('h2', '3', 'Other'),
			makeMatch('k2', 24),
			24,
			false
		);
		expect(other.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'sub' }),
			expect.any(Function)
		);
	});
});

describe('a resume whose row is matched again while it works', () => {
	it("pins no cap: the one it learned is the former show's", async () => {
		// The card is linked (from its pill, by keyboard, behind the
		// resume's overlay) while the click's cap lookup is out.
		let relinked = false;
		const h = makeHarness({
			since: () => {
				h.log.push('view');
				return () => !relinked;
			},
			fetchInteractiveCount: vi.fn().mockImplementation(async () => {
				h.log.push('interactive-count');
				relinked = true;
				return { count: 1, approximate: false };
			})
		});
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '1', 'Show'), makeMatch('k1', 1), 1, true);
		expect(h.counts).toEqual([]);
		// The view is the row as the click found it.
		expect(h.log.indexOf('view')).toBeLessThan(h.log.indexOf('settings'));
	});

	it('pins the cap while the row is still matched as the click found it', async () => {
		const h = makeHarness({ since: () => () => true });
		const start = makeStartResume(h.deps);
		await start(makeEntry('h1', '12', 'Show'), makeMatch('k1', 24), 24, false);
		expect(h.counts).toEqual([['h1', 12]]);
	});
});

describe('makeStartResume — an airing show', () => {
	// Five out of twelve announced, as the show page reads it.
	const FIVE_OUT = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
	const noCount = vi.fn(async () => ({ count: null, approximate: false }));

	it('plays the last aired episode again rather than one not out yet', async () => {
		const asked: string[] = [];
		const h = makeHarness({
			fetchInteractiveCount: noCount,
			airingFor: async (m) => {
				asked.push(m.id);
				return () => FIVE_OUT;
			}
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(asked).toEqual(['k1']);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
	});

	it('stops a probed count past the aired count as well', async () => {
		const h = makeHarness({ getPlayableCount: () => 7, airingFor: async () => () => FIVE_OUT });
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
	});

	it('reads the aired count once its count lookup has settled', async () => {
		// A page that lands while the lookup is out raises the floor and
		// moves the card: read before the lookup, the click would replay 5.
		let answer = FIVE_OUT;
		const h = makeHarness({
			fetchInteractiveCount: async () => {
				answer = { ...FIVE_OUT, aired: 7, next_episode: 8 };
				return { count: null, approximate: false };
			},
			airingFor: async () => () => answer
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('reads the aired count once the row has settled too', async () => {
		// The row's read is the click's last wait before it decides: a
		// page landing during it moves the card as well.
		let answer = FIVE_OUT;
		const h = makeHarness({
			getPlayableCount: () => 12,
			airingFor: async () => () => answer,
			currentNumber: async () => {
				answer = { ...FIVE_OUT, aired: 7, next_episode: 8 };
				return { ep_no: '5' };
			}
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('waits for a schedule still out before it decides', async () => {
		let land!: (read: () => typeof FIVE_OUT) => void;
		const h = makeHarness({
			fetchInteractiveCount: noCount,
			airingFor: () =>
				new Promise((r) => {
					land = r;
				})
		});
		const click = makeStartResume(h.deps)(
			makeEntry('h1', '5', 'Show'),
			makeMatch('k1', 12),
			12,
			false
		);
		await new Promise((r) => setTimeout(r, 0));
		expect(h.deps.resolvePlay).not.toHaveBeenCalled();
		land(() => FIVE_OUT);
		await click;
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
	});

	it('goes on when the schedule could not be read, which gates nothing', async () => {
		const h = makeHarness({
			fetchInteractiveCount: noCount,
			airingFor: () => Promise.reject(new Error('down'))
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('stops at the aired count for a show with no count anywhere', async () => {
		const h = makeHarness({
			fetchInteractiveCount: noCount,
			airingFor: async () => () => FIVE_OUT
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', null), null, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
	});

	it('goes on when the schedule is unknown, which gates nothing', async () => {
		const h = makeHarness({ fetchInteractiveCount: noCount, airingFor: async () => () => null });
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.any(Function)
		);
	});

	it('stops at the aired count after the row read moved the watched episode', async () => {
		// The card read 4; the row reads 5 once the cap is settled.
		const h = makeHarness({
			fetchInteractiveCount: noCount,
			airingFor: async () => () => FIVE_OUT,
			currentNumber: async () => ({ ep_no: '5' })
		});
		await makeStartResume(h.deps)(makeEntry('h1', '4', 'Show'), makeMatch('k1', 12), 12, false);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 5 }),
			expect.any(Function)
		);
	});
});

describe('makeStartResume — the watch is recorded once the player opened', () => {
	it('records it, and tells the trackers, only after the navigation to the player landed', async () => {
		let land!: () => void;
		const h = makeHarness({
			navigateToSession: vi
				.fn<NonNullable<StartResumeDeps['navigateToSession']>>()
				.mockImplementation(() => new Promise<void>((r) => (land = r)))
		});
		const started = makeStartResume(h.deps)(
			makeEntry('h1', '5', 'Show'),
			makeMatch('k1', 12),
			12,
			true
		);
		await vi.waitFor(() => expect(h.deps.navigateToSession).toHaveBeenCalled());
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
		land();
		await started;
		expect(h.deps.markWatched).toHaveBeenCalledWith(
			expect.objectContaining({ episode: 6 }),
			expect.anything()
		);
		expect(h.deps.syncTrackers).toHaveBeenCalledWith('k1', 6, 12, true, TITLE_K1);
	});

	it('records nothing when the navigation to the player fails, and lets the card go', async () => {
		const h = makeHarness({
			navigateToSession: vi
				.fn<NonNullable<StartResumeDeps['navigateToSession']>>()
				.mockRejectedValue(new Error('navigation failed'))
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
		expect(h.busyLog).toEqual(['k1', null]);
		expect(h.failures).toEqual([]);
	});

	it('records nothing when a later navigation overtook the one to the player, and lets the card go', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the player never opened on the session.
		const h = makeHarness({
			landed: vi.fn<NonNullable<StartResumeDeps['landed']>>().mockReturnValue(false)
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.navigateToSession).toHaveBeenCalled();
		expect(h.deps.landed).toHaveBeenCalledWith('k1', 's1');
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.deps.syncTrackers).not.toHaveBeenCalled();
		expect(h.busyLog).toEqual(['k1', null]);
		expect(h.failures).toEqual([]);
	});

	it('records nothing when opening the player throws', async () => {
		const h = makeHarness({
			navigateToSession: vi
				.fn<NonNullable<StartResumeDeps['navigateToSession']>>()
				.mockImplementation(() => {
					throw new Error('no router');
				})
		});
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.markWatched).not.toHaveBeenCalled();
		expect(h.busyLog).toEqual(['k1', null]);
	});

	it('asks the backend to write no history as the session resolves', async () => {
		const h = makeHarness();
		await makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, true);
		expect(h.deps.resolvePlay).toHaveBeenCalledWith(
			expect.objectContaining({ recordLater: true }),
			expect.any(Function)
		);
	});
});

describe('makeStartResume — a callback that throws', () => {
	// Home starts a Continue click with nothing to catch for it (the card's
	// click, a held card's play, the no-dub fallback): a throw must not
	// escape, nor leave the card busy, which would block every Continue
	// card until Home is left. A run that set the busy look ends it, tells
	// the viewer the click failed while they are still there, and the
	// throw is logged once ($lib/history/start-resume-settle).
	const boom = () => {
		throw new Error('the page could not take it');
	};
	async function run(
		overrides: Partial<StartResumeDeps>
	): Promise<{ h: Harness; failed: number; logged: unknown[][] }> {
		let failed = 0;
		const h = makeHarness({ failed: () => (failed += 1), ...overrides });
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			await expect(
				makeStartResume(h.deps)(makeEntry('h1', '5', 'Show'), makeMatch('k1', 12), 12, false)
			).resolves.toBeUndefined();
			return { h, failed, logged: logged.mock.calls };
		} finally {
			logged.mockRestore();
		}
	}

	it('frees the card and says so when a callback asked before the play throws', async () => {
		for (const overrides of [
			{ stepsCap: boom },
			{ versionOf: boom },
			{ leftPartWay: boom },
			{ modeFor: boom },
			{ openInside: boom },
			{ getSettings: async () => boom() }
		] satisfies Partial<StartResumeDeps>[]) {
			const { h, failed, logged } = await run(overrides);
			expect(h.busyLog.at(-1)).toBeNull();
			expect(failed).toBe(1);
			expect(logged).toHaveLength(1);
			expect(h.deps.resolvePlay).not.toHaveBeenCalled();
		}
	});

	it('says nothing to a viewer who moved on, and still frees the card', async () => {
		let here = true;
		const { h, failed, logged } = await run({
			claimNavigation: () => () => here,
			stepsCap: () => {
				here = false;
				return boom();
			}
		});
		expect(h.busyLog.at(-1)).toBeNull();
		expect(failed).toBe(0);
		expect(logged).toHaveLength(1);
	});

	it('touches no busy look it never set, and still says the click failed', async () => {
		const { h, failed, logged } = await run({ isBusy: boom });
		expect(h.busyLog).toEqual([]);
		expect(failed).toBe(1);
		expect(logged).toHaveLength(1);
	});

	it('says the click failed, once, when wording a failed play throws', async () => {
		const { h, failed, logged } = await run({
			resolvePlay: async () => {
				throw new Error('down');
			},
			onFailure: boom
		});
		expect(h.busyLog.at(-1)).toBeNull();
		// The failure was never put on screen: the viewer is told something.
		expect(failed).toBe(1);
		expect(logged).toHaveLength(1);
	});

	it('says nothing to a viewer who moved on while a failed play was worded', async () => {
		let here = true;
		const { failed, logged } = await run({
			claimNavigation: () => () => here,
			resolvePlay: async () => {
				throw new Error('down');
			},
			onFailure: async () => {
				here = false;
				throw new Error('the page could not take it');
			}
		});
		expect(failed).toBe(0);
		expect(logged).toHaveLength(1);
	});

	it('says the click failed when saying it could not be answered throws', async () => {
		// Where Continue goes could not be asked: the click says so itself,
		// once. A notice that throws was not seen, so the failure is shown.
		const onUnanswered = vi.fn(boom);
		const { h, failed, logged } = await run({
			steps: async () => {
				throw new Error('down');
			},
			onUnanswered
		});
		expect(h.busyLog.at(-1)).toBeNull();
		expect(onUnanswered).toHaveBeenCalledTimes(1);
		expect(failed).toBe(1);
		expect(logged).toHaveLength(1);
	});

	it('logs every throw on one line when freeing the card throws too', async () => {
		const { logged } = await run({
			stepsCap: boom,
			failed: boom
		});
		expect(logged).toHaveLength(1);
		expect(logged[0]).toHaveLength(3);
	});
});
