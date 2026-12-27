// The player's order for a file of several episodes reaching its end,
// and for a guessed card's settle landing after the play answered.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { fileFinished, recordSettled, type FileAtEnd, type SettledNow } from './file-end';
import type { FinishedFileDeps, PlayingFile } from './finished-file';
import type { FileEnd } from './settled-finish';

const SHOW = kitsuRefAnswer({
	id: '7',
	canonical_title: 'Gintama',
	episode_count: 201,
	status: 'finished'
});

function atEnd(over: Partial<FileAtEnd> = {}): FileAtEnd {
	return {
		show: SHOW,
		showId: '7',
		mode: 'sub',
		as: { kitsuId: '7', recordAs: '7', mirrors: true },
		fromGuess: false,
		guessSettled: false,
		unverified: false,
		...over
	};
}

function endDeps() {
	return {
		finished: vi.fn<FinishedFileDeps['finished']>(async () => ({ marked: 3 })),
		syncTrackers: vi.fn(async () => {}),
		forget: vi.fn(),
		note: vi.fn()
	};
}

/** Lets the answers already given reach what waits on them. */
const answered = () => new Promise((r) => setTimeout(r, 0));

describe('fileFinished', () => {
	it('does nothing at the end of a file of one episode', () => {
		const deps = endDeps();
		const now = vi.fn(() => ({ sessionId: 's1', file: atEnd() }));
		expect(fileFinished(4, null, now, deps)).toBeUndefined();
		expect(fileFinished(4, 4, now, deps)).toBeUndefined();
		expect(fileFinished(4, 3, now, deps)).toBeUndefined();
		expect(now).not.toHaveBeenCalled();
	});

	it('records the last episode the file holds, tells the trackers, and keeps what it came to for the session', async () => {
		const deps = endDeps();
		const end = fileFinished(1, 3, () => ({ sessionId: 's1', file: atEnd() }), deps);
		end?.();
		expect(deps.finished).toHaveBeenCalledWith(
			expect.objectContaining({ title: 'Gintama', episode: '1', covers: 3 }),
			{ key: '7', show: { title: 'Gintama', single: false }, episode: 3 }
		);
		expect(deps.note).toHaveBeenCalledTimes(1);
		const [session, recorded] = deps.note.mock.calls[0];
		expect(session).toBe('s1');
		await expect(recorded).resolves.toBe(3);
		expect(deps.syncTrackers).toHaveBeenCalledWith('7', 3, 201, true, {
			title: 'Gintama',
			single: false
		});
		expect(deps.forget.mock.calls).toEqual([
			['7', 2],
			['7', 3]
		]);
	});

	it("before the show's detail is read, forgets the later episodes' places and tells nobody", () => {
		const deps = endDeps();
		fileFinished(5, 7, () => ({ sessionId: 's1', file: atEnd({ show: null }) }), deps)?.();
		expect(deps.forget.mock.calls).toEqual([
			['7', 6],
			['7', 7]
		]);
		expect(deps.finished).not.toHaveBeenCalled();
		expect(deps.syncTrackers).not.toHaveBeenCalled();
		expect(deps.note).not.toHaveBeenCalled();
	});

	it('treats a detail with no title as not read yet', () => {
		const deps = endDeps();
		const untitled = { ...SHOW, canonical_title: '' } as KitsuAnimeRef;
		fileFinished(1, 2, () => ({ sessionId: 's1', file: atEnd({ show: untitled }) }), deps)?.();
		expect(deps.forget.mock.calls).toEqual([['7', 2]]);
		expect(deps.note).not.toHaveBeenCalled();
	});

	it('reads what the player has as the video ends, not as its listeners were armed', () => {
		// The detail loads after the listeners are armed: the end tells
		// the backend, as the page had it then.
		const deps = endDeps();
		let file = atEnd({ show: null });
		const end = fileFinished(1, 2, () => ({ sessionId: 's2', file }), deps);
		file = atEnd();
		end?.();
		expect(deps.note).toHaveBeenCalledWith('s2', expect.any(Promise));
	});

	it("writes nothing to the trackers for a guessed card's play not yet settled", async () => {
		const deps = endDeps();
		fileFinished(1, 2, () => ({ sessionId: 's1', file: atEnd({ fromGuess: true }) }), deps)?.();
		await deps.note.mock.calls[0][1];
		expect(deps.finished).toHaveBeenCalledTimes(1);
		expect(deps.syncTrackers).not.toHaveBeenCalled();
	});

	it('names its episodes as armed, whatever the player has as the video ends (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 400 }),
				fc.integer({ min: 1, max: 6 }),
				fc.boolean(),
				(episode, more, detailRead) => {
					const deps = endDeps();
					const covers = episode + more;
					const file = atEnd({ show: detailRead ? SHOW : null });
					fileFinished(episode, covers, () => ({ sessionId: 's', file }), deps)?.();
					// Read or not, the later episodes it holds are forgotten,
					// and only once the detail is read is the backend told.
					const later = Array.from({ length: more }, (_, i) => ['7', episode + 1 + i]);
					expect(deps.forget.mock.calls).toEqual(later);
					expect(deps.note).toHaveBeenCalledTimes(detailRead ? 1 : 0);
					if (detailRead) {
						expect(deps.finished.mock.calls[0][0]).toMatchObject({
							episode: String(episode),
							covers
						});
					}
				}
			)
		);
	});
});

function playing(over: Partial<PlayingFile> = {}): PlayingFile {
	return { ...atEnd(), episode: 1, covers: 2, ...over };
}

function settledNow(over: Partial<SettledNow> = {}, file: Partial<PlayingFile> = {}): SettledNow {
	return {
		play: {
			id: '7',
			show: SHOW,
			episode: 1,
			mode: 'sub',
			as: {
				guessRow: 'show-1-9',
				guessId: '9',
				shownId: '7',
				kitsuId: '7',
				recordAs: '7',
				mirrors: true
			},
			guess: true
		},
		end: undefined,
		file: playing({
			fromGuess: true,
			as: {
				guessRow: 'show-1-9',
				guessId: '9',
				shownId: '7',
				kitsuId: '7',
				recordAs: '7',
				mirrors: true
			},
			...file
		}),
		...over
	};
}

function settledDeps() {
	return {
		record: vi.fn(),
		finished: vi.fn<FinishedFileDeps['finished']>(async () => ({ marked: 2 })),
		syncTrackers: vi.fn(async () => {})
	};
}

describe('recordSettled', () => {
	it("makes no record before the show's detail is read: it is tried again", () => {
		const deps = settledDeps();
		const now = settledNow();
		expect(recordSettled(false, { ...now, play: { ...now.play, show: null } }, deps)).toBe(false);
		expect(deps.record).not.toHaveBeenCalled();
		expect(deps.finished).not.toHaveBeenCalled();
	});

	it('records the play in a session whose file was not watched to its end', () => {
		const deps = settledDeps();
		expect(recordSettled(false, settledNow(), deps)).toBe(true);
		expect(deps.record).toHaveBeenCalledTimes(1);
		expect(deps.record.mock.calls[0][0]).toMatchObject({ showId: '7', episode: 1 });
		expect(deps.finished).not.toHaveBeenCalled();
	});

	it("waits while the session's file end is still asked", () => {
		const deps = settledDeps();
		expect(recordSettled(false, settledNow({ end: { state: 'asking' } }), deps)).toBe(false);
		expect(deps.record).not.toHaveBeenCalled();
		expect(deps.finished).not.toHaveBeenCalled();
	});

	it("records the play with the settle's own unverified", () => {
		for (const unverified of [false, true]) {
			const deps = settledDeps();
			// The session's flag is the file's; the record is the settle's.
			recordSettled(unverified, settledNow({}, { unverified: !unverified }), deps);
			expect(deps.record.mock.calls[0][0]).toMatchObject({ unverified });
		}
	});

	it('records the play when the end recorded nothing', () => {
		const deps = settledDeps();
		const now = settledNow({ end: { state: 'answered', marked: null } });
		expect(recordSettled(false, now, deps)).toBe(true);
		expect(deps.record).toHaveBeenCalledTimes(1);
		expect(deps.finished).not.toHaveBeenCalled();
	});

	it("finishes the file again as the settled session's once its end recorded an episode", async () => {
		const deps = settledDeps();
		const base = settledNow({ end: { state: 'answered', marked: 2 } });
		// The show the session's watches are recorded as, apart from the
		// one it streams.
		const now = { ...base, play: { ...base.play, as: { ...base.play.as, recordAs: '42' } } };
		expect(recordSettled(false, now, deps)).toBe(true);
		expect(deps.record).not.toHaveBeenCalled();
		// The guess stands for the card's row now: recorded as the show.
		expect(deps.finished).toHaveBeenCalledWith(
			expect.objectContaining({ episode: '1', covers: 2, kitsu_id: '42', guess_row: 'show-1-9' }),
			expect.objectContaining({ key: '7', episode: 2 })
		);
		await answered();
		// Settled, it writes the trackers its last episode.
		expect(deps.syncTrackers).toHaveBeenCalledWith('7', 2, 201, true, {
			title: 'Gintama',
			single: false
		});
	});

	it('finishes nothing again for a file that holds one episode', () => {
		const deps = settledDeps();
		const now = settledNow({ end: { state: 'answered', marked: 2 } }, { covers: null });
		expect(recordSettled(false, now, deps)).toBe(true);
		expect(deps.finished).not.toHaveBeenCalled();
		expect(deps.record).not.toHaveBeenCalled();
	});

	it('writes no tracker for an episode the settle or the session could not verify', async () => {
		for (const [settle, session] of [
			[true, false],
			[false, true]
		]) {
			const deps = settledDeps();
			const now = settledNow({ end: { state: 'answered', marked: 2 } }, { unverified: session });
			recordSettled(settle, now, deps);
			await answered();
			expect(deps.finished).toHaveBeenCalledTimes(1);
			expect(deps.syncTrackers).not.toHaveBeenCalled();
		}
	});

	it('makes a record unless the detail is unread or the end is still asked (property)', () => {
		const ends = fc.constantFrom<FileEnd | undefined>(
			undefined,
			{ state: 'asking' },
			{ state: 'answered', marked: null },
			{ state: 'answered', marked: 2 }
		);
		fc.assert(
			fc.property(ends, fc.boolean(), fc.boolean(), (end, detailRead, unverified) => {
				const deps = settledDeps();
				const now = settledNow({ end });
				const made = recordSettled(
					unverified,
					{ ...now, play: { ...now.play, show: detailRead ? SHOW : null } },
					deps
				);
				const asking = end?.state === 'asking';
				expect(made).toBe(detailRead && !asking);
				// One of the two records at most, and only when one was made.
				const finishedAgain = made && end?.state === 'answered' && end.marked !== null;
				expect(deps.finished).toHaveBeenCalledTimes(finishedAgain ? 1 : 0);
				expect(deps.record).toHaveBeenCalledTimes(made && !finishedAgain ? 1 : 0);
			})
		);
	});
});
