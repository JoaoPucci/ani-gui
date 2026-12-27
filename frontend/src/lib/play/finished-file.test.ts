// Finishing a file that holds several episodes: the backend records the
// last of them, and the trackers are told it.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { PlayArgs } from '$lib/api';
import { finishFile, finishedFileOf, type FinishedFile, type PlayingFile } from './finished-file';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';

const ARGS: PlayArgs = { title: 'Gintama', episode: '1', mode: 'sub', kitsu_id: '7' };
/** How the tracker write's notice names the show. */
const GINTAMA = { title: 'Gintama', single: false };

function file(over: Partial<FinishedFile> = {}): FinishedFile {
	return {
		args: ARGS,
		showId: '7',
		episode: 1,
		covers: 2,
		mirror: true,
		seriesTotal: 12,
		seriesFinished: true,
		show: GINTAMA,
		...over
	};
}

describe('finishFile', () => {
	it('records the last episode the file holds and sets the trackers to it', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const syncTrackers = vi.fn(async () => {});
		expect(await finishFile(file(), { finished, syncTrackers })).toBe(2);
		// Named for the notice of a watch the history did not take: the
		// file's last episode.
		expect(finished).toHaveBeenCalledWith(
			{ ...ARGS, covers: 2 },
			{ key: '7', show: GINTAMA, episode: 2 }
		);
		expect(syncTrackers).toHaveBeenCalledWith('7', 2, 12, true, GINTAMA);
	});

	it('asks nothing for a file of one episode', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const syncTrackers = vi.fn(async () => {});
		const forget = vi.fn();
		expect(await finishFile(file({ covers: null }), { finished, syncTrackers, forget })).toBeNull();
		expect(finished).not.toHaveBeenCalled();
		expect(syncTrackers).not.toHaveBeenCalled();
		expect(forget).not.toHaveBeenCalled();
	});

	it('forgets where the later episodes it holds were left, whatever the backend answers', async () => {
		// Watched through, they are left part-way no more: Continue would
		// open the file again for a place kept in one.
		for (const finished of [
			vi.fn(async () => ({ marked: 3 })),
			vi.fn(() => Promise.reject(new Error('down')))
		]) {
			const forget = vi.fn();
			await finishFile(file({ covers: 3 }), {
				finished,
				syncTrackers: vi.fn(async () => {}),
				forget
			});
			expect(forget.mock.calls).toEqual([
				['7', 2],
				['7', 3]
			]);
		}
	});

	it('writes nothing to the trackers when the backend recorded nothing, or it failed', async () => {
		const syncTrackers = vi.fn(async () => {});
		const none = vi.fn(async () => ({ marked: null }));
		expect(await finishFile(file(), { finished: none, syncTrackers })).toBeNull();
		const failing = vi.fn(() => Promise.reject(new Error('down')));
		expect(await finishFile(file(), { finished: failing, syncTrackers })).toBeNull();
		expect(syncTrackers).not.toHaveBeenCalled();
	});

	it('writes nothing to the trackers for a play that does not, and survives a tracker failure', async () => {
		const finished = vi.fn(async () => ({ marked: 2 }));
		const quiet = vi.fn(async () => {});
		expect(await finishFile(file({ mirror: false }), { finished, syncTrackers: quiet })).toBe(2);
		expect(quiet).not.toHaveBeenCalled();
		const broken = vi.fn(() => Promise.reject(new Error('tracker down')));
		expect(await finishFile(file(), { finished, syncTrackers: broken })).toBe(2);
	});
});

// The player finishes a file with `void finishFile(...)`: its doc says
// it never rejects, so a callback that throws before handing back its
// promise is logged once, and the rest of finishing goes on.
describe('finishFile, a callback that throws', () => {
	const boom = () => {
		throw new Error('boom');
	};

	it('still tells the backend when forgetting a place throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const finished = vi.fn(async () => ({ marked: 2 }));
			const syncTrackers = vi.fn(async () => {});
			await expect(finishFile(file(), { finished, syncTrackers, forget: boom })).resolves.toBe(2);
			expect(finished).toHaveBeenCalledTimes(1);
			expect(syncTrackers).toHaveBeenCalledTimes(1);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('records nothing when telling the backend throws as it is asked, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const syncTrackers = vi.fn(async () => {});
			await expect(finishFile(file(), { finished: boom, syncTrackers })).resolves.toBeNull();
			expect(syncTrackers).not.toHaveBeenCalled();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('keeps the episode recorded when the trackers throw as they are asked, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const finished = vi.fn(async () => ({ marked: 2 }));
			await expect(finishFile(file(), { finished, syncTrackers: boom })).resolves.toBe(2);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('finishedFileOf', () => {
	const show = kitsuRefAnswer({
		canonical_title: 'Gintama',
		episode_count: 201,
		status: 'finished'
	});
	const playing = (over: Partial<PlayingFile> = {}): PlayingFile => ({
		show,
		showId: '7',
		episode: 1,
		covers: 2,
		mode: 'sub',
		as: { kitsuId: '7', recordAs: '7', mirrors: true },
		fromGuess: false,
		guessSettled: false,
		unverified: false,
		...over
	});

	it('names the play as a switch would, with what the trackers are told', () => {
		const file = finishedFileOf(playing({ mode: 'dub', version: 'uncensored' }));
		expect(file).toMatchObject({
			args: { title: 'Gintama', episode: '1', mode: 'dub', kitsu_id: '7', version: 'uncensored' },
			showId: '7',
			episode: 1,
			covers: 2,
			mirror: true,
			seriesTotal: 201,
			seriesFinished: true,
			show: GINTAMA
		});
	});

	it("names a guessed card's session as its plays do: the show it streams beside the one picked", () => {
		// The viewer picked another show for the card and kept watching:
		// the session still streams the show playing, by its own id.
		const file = finishedFileOf(
			playing({
				fromGuess: true,
				as: {
					guessRow: 'show-1-7',
					guessId: '9',
					shownId: '7',
					recordAs: '9',
					mirrors: true
				}
			})
		);
		expect(file?.args).toMatchObject({ guess_row: 'show-1-7', guess_id: '9', shown_id: '7' });
	});

	it("writes nothing to the trackers for a guessed card's play still unsettled, or one that does not mirror", () => {
		expect(finishedFileOf(playing({ fromGuess: true }))?.mirror).toBe(false);
		expect(finishedFileOf(playing({ as: { recordAs: '7', mirrors: false } }))?.mirror).toBe(false);
	});

	it("writes the trackers for a guessed card's play once its guess settled", () => {
		// The guess stands for the card's row: its plays already wrote the
		// trackers, and finishing a file of episodes 1-2 tells them 2.
		expect(finishedFileOf(playing({ fromGuess: true, guessSettled: true }))?.mirror).toBe(true);
		// Once another show was picked for the card from the session, the
		// trackers hear nothing of the stream, settled or not.
		const picked = { recordAs: '9', guessId: '9', shownId: '7', mirrors: false };
		expect(
			finishedFileOf(playing({ fromGuess: true, guessSettled: true, as: picked }))?.mirror
		).toBe(false);
	});

	it('writes nothing to the trackers for an episode the session could not verify, guessed or not', () => {
		// A row past Kitsu's count that may be an extra the provider
		// appended: a play of it writes no tracker, nor does its file's end.
		expect(finishedFileOf(playing({ unverified: true }))?.mirror).toBe(false);
		expect(
			finishedFileOf(playing({ fromGuess: true, guessSettled: true, unverified: true }))?.mirror
		).toBe(false);
	});

	it('mirrors exactly when the session mirrors, its episode is verified, and it is no guess or a guess that settled', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				(mirrors, fromGuess, guessSettled, unverified) => {
					const file = finishedFileOf(
						playing({ fromGuess, guessSettled, unverified, as: { recordAs: '7', mirrors } })
					);
					expect(file?.mirror).toBe(mirrors && !unverified && (!fromGuess || guessSettled));
				}
			)
		);
	});

	it('is nothing for a file of one episode, or before the show is read', () => {
		expect(finishedFileOf(playing({ covers: null }))).toBeNull();
		expect(finishedFileOf(playing({ covers: 1 }))).toBeNull();
		expect(finishedFileOf(playing({ show: null }))).toBeNull();
		expect(finishedFileOf(playing({ show: { ...show, canonical_title: '' } }))).toBeNull();
	});

	it('counts a show still airing as not finished, and one with no count as unknown', () => {
		const airing = finishedFileOf(
			playing({ show: { ...show, status: 'current', episode_count: null } })
		);
		expect(airing?.seriesFinished).toBe(false);
		expect(airing?.seriesTotal).toBeNull();
	});
});
