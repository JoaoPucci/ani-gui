// A Continue click nobody holds the promise of (Home's card `onclick`):
// a step that throws, outside the play's own catch or inside the
// failure it reports, settles the click.

import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { makeStartResume, type StartResumeDeps } from './start-resume';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { askFakeSteps } from '../../test/steps-fake';

afterEach(() => vi.restoreAllMocks());

const entry: HistoryEntry = { id: 'h1', ep_no: '5', title: 'Show' };
const match: KitsuAnimeRef = kitsuRefAnswer({
	id: 'k1',
	slug: 'slug-k1',
	canonical_title: 'Title k1',
	titles: {},
	episode_count: 12,
	subtype: 'TV',
	status: 'current',
	poster_image: null,
	start_date: null
});

interface Seen {
	busy: (string | null)[];
	progress: (string | null)[];
	failed: [string, unknown][];
	reported: unknown[];
}

function harness(overrides: Partial<StartResumeDeps> = {}) {
	const seen: Seen = { busy: [], progress: [], failed: [], reported: [] };
	const deps: StartResumeDeps = {
		isBusy: () => seen.busy.at(-1) != null,
		onBusy: (id) => seen.busy.push(id),
		onProgress: (label) => seen.progress.push(label),
		onFailure: (_title, e) => {
			seen.reported.push(e);
		},
		failed: (title, e) => seen.failed.push([title, e]),
		getSettings: async () => ({ mode: 'sub' }),
		getPlayableCount: () => 12,
		steps: askFakeSteps,
		setPlayableCount: () => {},
		fetchInteractiveCount: async () => ({ count: 12, approximate: false }),
		resolvePlay: async () => ({ session_id: 's1' }),
		markWatched: async () => {},
		syncTrackers: async () => {},
		navigateToSession: async () => {},
		landed: () => true,
		...overrides
	};
	return { deps, seen, start: makeStartResume(deps) };
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('makeStartResume — a throw nobody holds', () => {
	it('lets busy go and says the click failed when the settings load rejects', async () => {
		const logged = quiet();
		const thrown = new Error('settings unreadable');
		const { seen, start } = harness({ getSettings: () => Promise.reject(thrown) });
		await expect(start(entry, match, 12, false)).resolves.toBeUndefined();
		expect(seen.busy).toEqual(['k1', null]);
		expect(seen.failed).toEqual([['Title k1', thrown]]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('does the same for a step after busy that throws synchronously', async () => {
		const logged = quiet();
		const thrown = new Error('the audio cannot be read');
		const { seen, start } = harness({
			modeFor: () => {
				throw thrown;
			}
		});
		await start(entry, match, 12, false);
		expect(seen.busy.at(-1)).toBeNull();
		expect(seen.progress.at(-1)).toBeNull();
		expect(seen.failed).toEqual([['Title k1', thrown]]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it("says the play's own failure when reporting it throws", async () => {
		const logged = quiet();
		const playError = { kind: 'upstream', status: 503 };
		const thrown = new Error('the wording cannot be looked up');
		const { seen, start } = harness({
			resolvePlay: () => Promise.reject(playError),
			onFailure: async () => {
				throw thrown;
			}
		});
		await start(entry, match, 12, false);
		expect(seen.busy).toEqual(['k1', null]);
		expect(seen.failed).toEqual([['Title k1', playError]]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('says nothing more once the failure was reported', async () => {
		quiet();
		const { seen, start } = harness({
			resolvePlay: () => Promise.reject(new Error('down')),
			onBusy: (id) => {
				seen.busy.push(id);
				// Letting busy go after the report is what throws.
				if (id === null && seen.reported.length > 0) throw new Error('busy cannot be let go');
			}
		});
		await start(entry, match, 12, false);
		expect(seen.reported).toHaveLength(1);
		expect(seen.failed).toEqual([]);
	});

	it('says nothing once the viewer moved on', async () => {
		quiet();
		let here = true;
		const { seen, start } = harness({
			claimNavigation: () => () => here,
			getSettings: async () => {
				here = false;
				throw new Error('late');
			}
		});
		await start(entry, match, 12, false);
		expect(seen.busy.at(-1)).toBeNull();
		expect(seen.failed).toEqual([]);
	});

	it('leaves busy alone for a click turned away before it held it', async () => {
		quiet();
		const { seen, start } = harness({
			isBusy: () => {
				throw new Error('cannot tell');
			}
		});
		await start(entry, match, 12, false);
		expect(seen.busy).toEqual([]);
		expect(seen.failed).toEqual([['Title k1', expect.any(Error)]]);
	});

	it('never rejects, and never leaves busy held after a throw', async () => {
		const steps = ['getSettings', 'modeFor', 'isGuess', 'leftPartWay', 'markStarted'] as const;
		await fc.assert(
			fc.asyncProperty(fc.constantFrom(...steps), fc.boolean(), async (step, here) => {
				const logged = quiet();
				const thrown = new Error(step);
				const fail = () => {
					throw thrown;
				};
				const { seen, start } = harness({
					claimNavigation: () => () => here,
					[step]: step === 'getSettings' ? () => Promise.reject(thrown) : fail
				});
				await start(entry, match, 12, false);
				expect(seen.busy.at(-1) ?? null).toBeNull();
				// The click is the viewer's to hear about only while they
				// are still there; one that lapsed before the play was
				// asked for lets busy go and asks nothing.
				expect(seen.failed).toEqual(here ? [['Title k1', thrown]] : []);
				logged.mockRestore();
			})
		);
	});
});
