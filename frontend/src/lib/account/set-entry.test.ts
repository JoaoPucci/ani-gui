import { describe, expect, it, vi } from 'vitest';
import { removeEntryAcrossTrackers, setEntryAcrossTrackers } from './set-entry';
import { AccountApiError } from './api';
import { SupersededError } from './save-when-allowed';
import type { EntryView, ListEntry, ListStatus, Provider } from './types';

import type { RunWrite, SetEntryDeps } from './set-entry';
import { saveWhenTrackerAllows } from './busy-save';
import { pushWatchedToTrackers } from './push-watched';
import type { RemoveEntryDeps } from './set-entry';
function fakeEntry(provider: Provider): ListEntry {
	return {
		provider,
		media_id: 21,
		mal_id: 21,
		status: 'watching',
		progress_episodes: 3,
		score_0_to_100: null,
		updated_at_epoch_s: 1,
		title: 'One Piece'
	};
}

const present: EntryView = { status: 'watching', progress: 3 };

describe('setEntryAcrossTrackers', () => {
	it('per provider: omits status where the row exists + status is unchanged, sends it where the row is missing', async () => {
		// anilist already has the title (keep its own status — send progress
		// only); mal lacks it (must be created with the editor's status).
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (p: Provider): Promise<EntryView | null> => (p === 'anilist' ? present : null)
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const out = await setEntryAcrossTrackers(
			{ connected: ['anilist', 'mal'], bearerFor: () => 'tok', getEntry, setEntry },
			'kitsu-12',
			{ status: 'watching', statusChanged: false, progress: 6 }
		);
		expect(out).toEqual({ written: 2, failed: 0 });
		expect(setEntry).toHaveBeenCalledWith('anilist', 'tok', { kitsu_id: 'kitsu-12', progress: 6 });
		expect(setEntry).toHaveBeenCalledWith('mal', 'tok', {
			kitsu_id: 'kitsu-12',
			status: 'watching',
			progress: 6
		});
	});

	it('sends status to every provider when the user changed it (a deliberate convergence)', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => present
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const out = await setEntryAcrossTrackers(
			{ connected: ['anilist', 'mal'], bearerFor: () => 'tok', getEntry, setEntry },
			'kitsu-12',
			{ status: 'paused', statusChanged: true, progress: 6 }
		);
		expect(out).toEqual({ written: 2, failed: 0 });
		for (const p of ['anilist', 'mal'] as Provider[]) {
			expect(setEntry).toHaveBeenCalledWith(p, 'tok', {
				kitsu_id: 'kitsu-12',
				status: 'paused',
				progress: 6
			});
		}
	});

	it('a provider with no bearer is a failure (unreachable), and is neither read nor written', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => null
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const out = await setEntryAcrossTrackers(
			{
				connected: ['anilist', 'mal'],
				bearerFor: (p) => (p === 'anilist' ? 'tok-a' : null),
				getEntry,
				setEntry
			},
			'kitsu-12',
			{ status: 'planning', statusChanged: false, progress: 0 }
		);
		expect(out).toEqual({ written: 1, failed: 1 });
		expect(getEntry).toHaveBeenCalledTimes(1);
		expect(setEntry).toHaveBeenCalledTimes(1);
	});

	// As for a watched episode: no bearer as the save starts, and its
	// runner still decides it, its try sending with the bearer it finds.
	it('runs a save that has no bearer as it starts, and writes it with the bearer its try finds', async () => {
		const ran: Provider[] = [];
		let reads = 0;
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const out = await setEntryAcrossTrackers(
			{
				connected: ['mal'],
				bearerFor: () => (reads++ === 0 ? null : 'tok-m'),
				getEntry: async () => null,
				setEntry,
				runWrite: (provider, _kitsuId, attempt, fields = []) => {
					ran.push(provider);
					return attempt({ left: () => fields });
				}
			},
			'kitsu-12',
			{ status: 'planning', statusChanged: false, progress: 0 }
		);
		expect(ran).toEqual(['mal']);
		expect(out).toEqual({ written: 1, failed: 0 });
		expect(setEntry).toHaveBeenCalledWith('mal', 'tok-m', expect.anything());
	});

	it('counts a save superseded, not failed, when its try finds no bearer and its account has gone', async () => {
		const noteFailure = vi.fn();
		const out = await setEntryAcrossTrackers(
			{
				connected: ['mal'],
				bearerFor: () => null,
				getEntry: async () => null,
				setEntry: async (p: Provider) => fakeEntry(p),
				noteFailure,
				runWrite: (_provider, _kitsuId, attempt) => attempt({ left: () => [] })
			},
			'kitsu-12',
			{ status: 'planning', statusChanged: false, progress: 0 }
		);
		expect(out).toEqual({ written: 0, failed: 0, superseded: true });
		expect(noteFailure).not.toHaveBeenCalled();
	});

	it('an unmappable setEntry (null) is neither written nor failed; a throw is a failure', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => null
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) => {
			if (p === 'anilist') throw new Error('network'); // failed
			if (p === 'mal') return null; // unmappable → neither
			return fakeEntry(p); // inhouse → written
		});
		const out = await setEntryAcrossTrackers(
			{ connected: ['anilist', 'mal', 'inhouse'], bearerFor: () => 'tok', getEntry, setEntry },
			'kitsu-12',
			{ status: 'planning', statusChanged: false, progress: 0 }
		);
		expect(out).toEqual({ written: 1, failed: 1 });
	});

	it('hands each failed save on with its error and the bearer it was sent with', async () => {
		const error = new Error('network');
		const noted: unknown[][] = [];
		let reads = 0;
		await setEntryAcrossTrackers(
			{
				connected: ['anilist', 'mal'],
				// mal's first read is the start's, its second the send's.
				bearerFor: (p) => (p === 'mal' && reads++ > 0 ? 'tok-new' : 'tok'),
				getEntry: async () => present,
				setEntry: async (p: Provider) => {
					if (p === 'mal') throw error;
					return fakeEntry(p);
				},
				noteFailure: (...args) => noted.push(args)
			},
			'kitsu-12',
			{ status: 'watching', statusChanged: false, progress: 6 }
		);
		expect(noted).toEqual([['mal', error, 'tok-new']]);
	});

	it('hands nothing on for a save a newer one replaced', async () => {
		const noteFailure = vi.fn();
		await setEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => 'tok',
				getEntry: async () => present,
				setEntry: async () => fakeEntry('anilist'),
				runWrite: async () => {
					throw new SupersededError();
				},
				noteFailure
			},
			'kitsu-12',
			{ status: 'watching', statusChanged: false, progress: 6 }
		);
		expect(noteFailure).not.toHaveBeenCalled();
	});

	it('no-ops with no connected providers or empty kitsu id', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => null
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const save = { status: 'planning' as const, statusChanged: false, progress: 0 };
		expect(
			await setEntryAcrossTrackers(
				{ connected: [], bearerFor: () => 't', getEntry, setEntry },
				'k',
				save
			)
		).toEqual({ written: 0, failed: 0 });
		expect(
			await setEntryAcrossTrackers(
				{ connected: ['anilist'], bearerFor: () => 't', getEntry, setEntry },
				'',
				save
			)
		).toEqual({ written: 0, failed: 0 });
		expect(setEntry).not.toHaveBeenCalled();
	});
});

describe('removeEntryAcrossTrackers', () => {
	it('reports removed for present trackers only; an absent tracker is neither removed nor failed', async () => {
		// AniList has the row and is asked to delete it; MAL does not, and
		// its stale cached row, if any, is cleared locally without asking
		// MAL anything. The absent row does not count toward the tally.
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (p: Provider): Promise<EntryView | null> => (p === 'anilist' ? present : null)
		);
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async () => undefined);
		const forgetCached = vi.fn<NonNullable<RemoveEntryDeps['forgetCached']>>(async () => undefined);
		const out = await removeEntryAcrossTrackers(
			{
				connected: ['anilist', 'mal'],
				bearerFor: () => 'tok',
				getEntry,
				removeEntry,
				forgetCached
			},
			'kitsu-12'
		);
		expect(out).toEqual({ removed: 1, failed: 0 });
		expect(removeEntry).toHaveBeenCalledTimes(1);
		expect(removeEntry).toHaveBeenCalledWith('anilist', 'tok', 'kitsu-12');
		expect(forgetCached).toHaveBeenCalledTimes(1);
		expect(forgetCached).toHaveBeenCalledWith('mal', 'kitsu-12');
	});

	it('runs a removal that has no bearer as it starts, and removes with the bearer its try finds', async () => {
		const ran: Provider[] = [];
		let reads = 0;
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async () => undefined);
		const out = await removeEntryAcrossTrackers(
			{
				connected: ['mal'],
				bearerFor: () => (reads++ === 0 ? null : 'tok-m'),
				getEntry: async () => present,
				removeEntry,
				runWrite: (provider, _kitsuId, attempt, fields = ['status', 'progress']) => {
					ran.push(provider);
					return attempt({ left: () => fields });
				}
			},
			'kitsu-12'
		);
		expect(ran).toEqual(['mal']);
		expect(out).toEqual({ removed: 1, failed: 0 });
		expect(removeEntry).toHaveBeenCalledWith('mal', 'tok-m', 'kitsu-12');
	});

	it('counts a removal superseded, not failed, when its try finds no bearer and its account has gone', async () => {
		const out = await removeEntryAcrossTrackers(
			{
				connected: ['mal'],
				bearerFor: () => null,
				getEntry: async () => present,
				removeEntry: async () => undefined,
				runWrite: (_provider, _kitsuId, attempt) => attempt({ left: () => [] })
			},
			'kitsu-12'
		);
		expect(out).toEqual({ removed: 0, failed: 0, superseded: true });
	});

	it('a present tracker whose delete fails is reported as failed (partial removal)', async () => {
		// Both have the row; mal removes, anilist's delete throws. The result
		// must surface the failure so the editor keeps the entry visible
		// rather than claiming a clean removal.
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => present
		);
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async (p: Provider) => {
			if (p === 'anilist') throw new Error('boom');
		});
		const out = await removeEntryAcrossTrackers(
			{ connected: ['anilist', 'mal'], bearerFor: () => 'tok', getEntry, removeEntry },
			'kitsu-12'
		);
		expect(out).toEqual({ removed: 1, failed: 1 });
	});

	it('hands each failed removal on with its error and the bearer it was sent with', async () => {
		const error = new Error('boom');
		const noted: unknown[][] = [];
		const reads: Record<string, number> = {};
		await removeEntryAcrossTrackers(
			{
				connected: ['anilist', 'mal'],
				// Each provider's first read is the start's, its second the send's.
				bearerFor: (p) => ((reads[p] = (reads[p] ?? 0) + 1) > 1 ? `tok-${p}-new` : `tok-${p}`),
				getEntry: async () => present,
				removeEntry: async (p: Provider) => {
					if (p === 'anilist') throw error;
				},
				noteFailure: (...args) => noted.push(args)
			},
			'kitsu-12'
		);
		expect(noted).toEqual([['anilist', error, 'tok-anilist-new']]);
	});

	it('no-ops with no connected providers', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => present
		);
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async () => undefined);
		expect(
			await removeEntryAcrossTrackers(
				{ connected: [], bearerFor: () => 't', getEntry, removeEntry },
				'k'
			)
		).toEqual({ removed: 0, failed: 0 });
		expect(removeEntry).not.toHaveBeenCalled();
	});
});

describe('rate-limit detection (429 surfaced distinctly)', () => {
	it('setEntryAcrossTrackers flags rateLimited when a provider call 429s', async () => {
		// A 429 still counts as failed (the write didn't land), but the flag
		// lets the editor show a "trackers are rate-limiting" toast instead of
		// the generic failure copy.
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => null
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async () => {
			throw new AccountApiError(429, 'rate limited');
		});
		const out = await setEntryAcrossTrackers(
			{ connected: ['anilist'], bearerFor: () => 'tok', getEntry, setEntry },
			'kitsu-12',
			{ status: 'watching', statusChanged: false, progress: 5 }
		);
		expect(out.failed).toBe(1);
		expect(out.rateLimited).toBe(true);
	});

	it('setEntryAcrossTrackers does not flag rateLimited for a non-429 failure', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => null
		);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async () => {
			throw new AccountApiError(502, 'bad gateway');
		});
		const out = await setEntryAcrossTrackers(
			{ connected: ['anilist'], bearerFor: () => 'tok', getEntry, setEntry },
			'kitsu-12',
			{ status: 'watching', statusChanged: false, progress: 5 }
		);
		expect(out.failed).toBe(1);
		expect(out.rateLimited).toBeFalsy();
	});

	it('removeEntryAcrossTrackers flags rateLimited when the read 429s', async () => {
		const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
			async (): Promise<EntryView | null> => {
				throw new AccountApiError(429, 'rate limited');
			}
		);
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async () => undefined);
		const out = await removeEntryAcrossTrackers(
			{ connected: ['anilist'], bearerFor: () => 'tok', getEntry, removeEntry },
			'kitsu-12'
		);
		expect(out.failed).toBe(1);
		expect(out.rateLimited).toBe(true);
	});
});

// A rewatch is set deliberately, so it reaches every tracker as picked —
// MyAnimeList, which has no rewatch status of its own, holds it as a Watching
// row being rewatched — whatever row the tracker had.
describe('setEntryAcrossTrackers — a rewatch reaches every tracker', () => {
	const rows: [string, EntryView | null][] = [
		['a Completed row', { status: 'completed', progress: 26 }],
		['a Watching row', present],
		['no row', null]
	];
	for (const [name, row] of rows) {
		it(`sends MyAnimeList the rewatch on ${name}`, async () => {
			const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
				async (): Promise<EntryView | null> => row
			);
			const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
				fakeEntry(p)
			);
			const out = await setEntryAcrossTrackers(
				{ connected: ['anilist', 'mal'], bearerFor: () => 'tok', getEntry, setEntry },
				'kitsu-1',
				{ status: 'rewatching', statusChanged: true, progress: 3, total: 26 }
			);
			for (const p of ['anilist', 'mal'] as Provider[]) {
				expect(setEntry).toHaveBeenCalledWith(p, 'tok', {
					kitsu_id: 'kitsu-1',
					status: 'rewatching',
					progress: 3
				});
			}
			expect(out).toEqual({ written: 2, failed: 0 });
		});
	}
});

// Every other status reaches MyAnimeList as the user picked it too.
describe('setEntryAcrossTrackers — every other status on MyAnimeList', () => {
	const cases: [ListStatus, number][] = [
		['watching', 6],
		['paused', 6],
		['dropped', 6],
		['planning', 0],
		['completed', 26]
	];
	for (const [status, progress] of cases) {
		it(`sends ${status} as picked`, async () => {
			const getEntry = vi.fn<NonNullable<SetEntryDeps['getEntry']>>(
				async (): Promise<EntryView | null> => present
			);
			const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
				fakeEntry(p)
			);
			const out = await setEntryAcrossTrackers(
				{ connected: ['mal'], bearerFor: () => 'tok', getEntry, setEntry },
				'kitsu-1',
				{ status, statusChanged: true, progress: status === 'planning' ? 0 : 6, total: 26 }
			);
			expect(out).toEqual({ written: 1, failed: 0 });
			expect(setEntry).toHaveBeenCalledWith('mal', 'tok', {
				kitsu_id: 'kitsu-1',
				...(status === 'watching' ? {} : { status }),
				progress
			});
		});
	}
});

// A write takes its fields from the older writes of the show as it is
// made, not once its bearer is in: an older write whose bearer lookup
// is slower (a token refreshed first, say) must not start after a newer
// one and send over it.
describe('two writes of a show, the older slower to find its bearer', () => {
	const ledger: RunWrite = (provider, kitsuId, attempt, fields) =>
		saveWhenTrackerAllows(provider, kitsuId, attempt, fields);
	const slowBearer = () => {
		let release!: (bearer: string) => void;
		const bearer = new Promise<string>((resolve) => (release = resolve));
		return { bearer, release };
	};

	it('writes the newer save, and lets the older go', async () => {
		const { bearer, release } = slowBearer();
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const deps = (bearerFor: SetEntryDeps['bearerFor']): SetEntryDeps => ({
			connected: ['anilist'],
			bearerFor,
			getEntry: async () => present,
			setEntry,
			runWrite: ledger
		});
		const older = setEntryAcrossTrackers(
			deps(() => bearer),
			'kitsu-order-save',
			{
				status: 'paused',
				statusChanged: true,
				progress: 3
			}
		);
		const newer = await setEntryAcrossTrackers(
			deps(() => 'tok'),
			'kitsu-order-save',
			{
				status: 'completed',
				statusChanged: true,
				progress: 12
			}
		);
		release('tok');
		expect(newer).toEqual({ written: 1, failed: 0 });
		expect(await older).toEqual({ written: 0, failed: 0, superseded: true });
		expect(setEntry).toHaveBeenCalledTimes(1);
		expect(setEntry).toHaveBeenCalledWith('anilist', 'tok', {
			kitsu_id: 'kitsu-order-save',
			status: 'completed',
			progress: 12
		});
	});

	it('sends an older save only the status a newer watched episode left it', async () => {
		const { bearer, release } = slowBearer();
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const updateProgress = vi.fn(async () => null);
		const save = setEntryAcrossTrackers(
			{
				connected: ['mal'],
				bearerFor: () => bearer,
				getEntry: async () => present,
				setEntry,
				runWrite: ledger
			},
			'kitsu-order-watched',
			{ status: 'paused', statusChanged: true, progress: 3 }
		);
		await pushWatchedToTrackers(
			{ connected: ['mal'], bearerFor: () => 'tok', updateProgress, runWrite: ledger },
			'kitsu-order-watched',
			4
		);
		release('tok');
		expect(await save).toEqual({ written: 1, failed: 0 });
		expect(updateProgress).toHaveBeenCalledWith('mal', 'tok', {
			kitsu_id: 'kitsu-order-watched',
			progress: 4
		});
		expect(setEntry).toHaveBeenCalledTimes(1);
		expect(setEntry).toHaveBeenCalledWith('mal', 'tok', {
			kitsu_id: 'kitsu-order-watched',
			status: 'paused'
		});
	});

	it('writes a newer save over an older removal, and lets the removal go', async () => {
		const { bearer, release } = slowBearer();
		const removeEntry = vi.fn<NonNullable<RemoveEntryDeps['removeEntry']>>(async () => undefined);
		const setEntry = vi.fn<NonNullable<SetEntryDeps['setEntry']>>(async (p: Provider) =>
			fakeEntry(p)
		);
		const removal = removeEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => bearer,
				getEntry: async () => present,
				removeEntry,
				runWrite: ledger
			},
			'kitsu-order-removal'
		);
		const save = await setEntryAcrossTrackers(
			{
				connected: ['anilist'],
				bearerFor: () => 'tok',
				getEntry: async () => present,
				setEntry,
				runWrite: ledger
			},
			'kitsu-order-removal',
			{ status: 'watching', statusChanged: true, progress: 4 }
		);
		release('tok');
		expect(save).toEqual({ written: 1, failed: 0 });
		expect(await removal).toEqual({ removed: 0, failed: 0, superseded: true });
		expect(removeEntry).not.toHaveBeenCalled();
	});
});
