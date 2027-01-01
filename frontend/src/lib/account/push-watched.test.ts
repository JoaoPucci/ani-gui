import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { pushWatchedToTrackers, watchedStatus } from './push-watched';
import type { Provider } from './types';
import type { HeldWrite, WriteField } from './save-when-allowed';
import { saveWhenTrackerAllows } from './busy-save';

function deps(overrides: Partial<Parameters<typeof pushWatchedToTrackers>[0]> = {}) {
	const calls: Array<{ provider: Provider; bearer: string; body: unknown }> = [];
	const base = {
		connected: ['anilist', 'mal'] as Provider[],
		bearerFor: (p: Provider) => `bearer-${p}`,
		updateProgress: vi.fn(async (provider: Provider, bearer: string, body: unknown) => {
			calls.push({ provider, bearer, body });
			return null;
		})
	};
	return { d: { ...base, ...overrides }, calls };
}

describe('pushWatchedToTrackers', () => {
	it('fans out to every connected provider with kitsu_id + progress and no status override', async () => {
		// A normal progress update sends no status,
		// so it never downgrades a rewatching/paused tracker row.
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'kitsu-12', 7);
		expect(calls).toHaveLength(2);
		expect(calls[0]).toEqual({
			provider: 'anilist',
			bearer: 'bearer-anilist',
			body: { kitsu_id: 'kitsu-12', progress: 7 }
		});
		expect(calls[1].provider).toBe('mal');
	});

	// A tracker with no bearer as the write starts is still the write's:
	// its runner decides it (a dropped account supersedes it there, as it
	// does any write), and its try sends with the bearer it finds then.
	it('runs a write that has no bearer as it starts, and sends it with the bearer its try finds', async () => {
		const ran: Provider[] = [];
		let malReads = 0;
		const { d, calls } = deps({
			bearerFor: (p) => (p === 'mal' ? (malReads++ === 0 ? null : 'bearer-mal') : 'bearer-anilist'),
			runWrite: async <T>(
				provider: Provider,
				_kitsuId: string,
				attempt: (held: HeldWrite) => Promise<T>,
				fields: readonly WriteField[] = ['progress']
			) => {
				ran.push(provider);
				return attempt({ left: () => fields });
			}
		});
		await pushWatchedToTrackers(d, 'kitsu-12', 1);
		expect(ran.sort()).toEqual(['anilist', 'mal']);
		expect(calls.map((c) => [c.provider, c.bearer]).sort()).toEqual([
			['anilist', 'bearer-anilist'],
			['mal', 'bearer-mal']
		]);
	});

	// No bearer because the account has gone: nothing of the write is
	// left, and it is let go of without a word, as with a bearer in hand.
	it('lets a write go without a word when its try finds no bearer and its account has gone', async () => {
		const reported: Provider[] = [];
		const { d, calls } = deps({
			connected: ['mal'],
			bearerFor: () => null,
			runWrite: async <T>(
				_provider: Provider,
				_kitsuId: string,
				attempt: (held: HeldWrite) => Promise<T>
			) => attempt({ left: () => [] }),
			reportFailure: (provider: Provider) => reported.push(provider)
		});
		await pushWatchedToTrackers(d, 'kitsu-12', 1);
		expect(calls).toEqual([]);
		expect(reported).toEqual([]);
	});

	it('reports a write whose try finds no bearer either, and sends it nowhere', async () => {
		const reported: [Provider, string | null][] = [];
		const { d, calls } = deps({
			bearerFor: (p) => (p === 'mal' ? null : 'bearer-anilist'),
			reportFailure: (provider: Provider, _e: unknown, bearer: string | null) =>
				reported.push([provider, bearer])
		});
		await pushWatchedToTrackers(d, 'kitsu-12', 1);
		expect(calls.map((c) => c.provider)).toEqual(['anilist']);
		expect(reported).toEqual([['mal', null]]);
	});

	it('is best-effort: one provider failing does not block the others or throw', async () => {
		const calls: Provider[] = [];
		const d = {
			connected: ['anilist', 'mal'] as Provider[],
			bearerFor: (p: Provider) => `bearer-${p}`,
			updateProgress: vi.fn(async (provider: Provider) => {
				calls.push(provider);
				if (provider === 'anilist') throw new Error('network');
				return null;
			})
		};
		await expect(pushWatchedToTrackers(d, 'kitsu-12', 3)).resolves.toBeUndefined();
		expect(calls.sort()).toEqual(['anilist', 'mal']);
	});

	it('runs each write through the injected runner and reports the provider whose write failed', async () => {
		const ran: Provider[] = [];
		const reported: Provider[] = [];
		const d = {
			connected: ['anilist', 'mal'] as Provider[],
			bearerFor: (p: Provider) => `bearer-${p}`,
			updateProgress: vi.fn(async (provider: Provider) => {
				if (provider === 'mal') throw new Error('network');
				return null;
			}),
			runWrite: async <T>(
				provider: Provider,
				_kitsuId: string,
				attempt: (held: HeldWrite) => Promise<T>,
				fields: readonly WriteField[] = ['progress']
			) => {
				ran.push(provider);
				return attempt({ left: () => fields });
			},
			reportFailure: (provider: Provider) => reported.push(provider)
		};
		await pushWatchedToTrackers(d, 'kitsu-12', 3);
		expect(ran.sort()).toEqual(['anilist', 'mal']);
		expect(reported).toEqual(['mal']);
	});

	it('reports a failure with the bearer the write was sent with, refreshed or not', async () => {
		// The bearer is read again as the write goes: the one it went with
		// is the one a refusal is about.
		const reported: [Provider, string | null][] = [];
		let reads = 0;
		const d = {
			connected: ['anilist'] as Provider[],
			bearerFor: () => (reads++ === 0 ? 'tok-old' : 'tok-new'),
			updateProgress: vi.fn(async () => {
				throw new Error('refused');
			}),
			reportFailure: (provider: Provider, _e: unknown, bearer: string | null) =>
				reported.push([provider, bearer])
		};
		await pushWatchedToTrackers(d, 'kitsu-12', 3);
		expect(reported).toEqual([['anilist', 'tok-new']]);
	});

	it('reports the bearer the write started with when none is to be had as it goes', async () => {
		const reported: [Provider, string | null][] = [];
		let reads = 0;
		const d = {
			connected: ['anilist'] as Provider[],
			bearerFor: () => (reads++ === 0 ? 'tok-start' : null),
			updateProgress: vi.fn(async () => {
				throw new Error('refused');
			}),
			reportFailure: (provider: Provider, _e: unknown, bearer: string | null) =>
				reported.push([provider, bearer])
		};
		await pushWatchedToTrackers(d, 'kitsu-12', 3);
		expect(reported).toEqual([['anilist', 'tok-start']]);
	});

	it('no-ops on empty kitsu_id or no connected providers', async () => {
		const { d: d1, calls: c1 } = deps();
		await pushWatchedToTrackers(d1, '', 5);
		expect(c1).toHaveLength(0);
		const { d: d2, calls: c2 } = deps({ connected: [] });
		await pushWatchedToTrackers(d2, 'kitsu-12', 5);
		expect(c2).toHaveLength(0);
	});
});

describe('pushWatchedToTrackers finale status', () => {
	it('marks completed on the finale of a finished finite series', async () => {
		// Episode N of an N-episode show should
		// move the tracker to completed. Gated on the series being
		// finished, and the only case that sends a status at all.
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'kitsu-12', 12, 12, true);
		expect(calls[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 12, status: 'completed' });
	});

	it('sends no status at the latest episode of a still-airing series', async () => {
		// The playable cap for an airing show is
		// the latest released episode, so the episode reaches the cap — but a
		// non-finished series must not be completed (progress only).
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'kitsu-12', 12, 12, false);
		expect(calls[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 12 });
	});

	it('sends no status mid-series', async () => {
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'kitsu-12', 6, 12, true);
		expect(calls[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 6 });
	});

	it('sends no status when episode_count is unknown (null/0)', async () => {
		const { d: d1, calls: c1 } = deps();
		await pushWatchedToTrackers(d1, 'kitsu-12', 6, null, true);
		expect(c1[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 6 });
		const { d: d2, calls: c2 } = deps();
		await pushWatchedToTrackers(d2, 'kitsu-12', 6, 0, true);
		expect(c2[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 6 });
	});
});

describe('pushWatchedToTrackers past the finale', () => {
	it('sends no status for a whole episode the provider lists past Kitsu’s count', async () => {
		// A finished 12-episode Kitsu show whose provider plays a 13th:
		// that episode is not Kitsu's finale, and a tracker counting 13
		// would otherwise be completed on an episode whose place in its
		// numbering is unknown (a prologue or recap it counts elsewhere).
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'kitsu-12', 13, 12, true);
		expect(calls[0].body).toEqual({ kitsu_id: 'kitsu-12', progress: 13 });
	});

	it('completes only Kitsu’s own last episode of a finished show', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 3000 }),
				fc.option(fc.integer({ min: 0, max: 3000 })),
				fc.boolean(),
				(episode, total, finished) => {
					const finale = finished && total !== null && total > 0 && episode === total;
					expect(watchedStatus(episode, total, finished)).toBe(finale ? 'completed' : null);
				}
			)
		);
	});
});

describe('pushWatchedToTrackers — a fractional extra', () => {
	it('moves no tracker for a recap', async () => {
		// MAL and AniList count progress in whole episodes (the backend
		// takes it as an integer), and a recap the provider numbers 7.5
		// is not one of them.
		const { d, calls } = deps();
		await pushWatchedToTrackers(d, 'k1', 7.5, 12, true);
		expect(calls).toEqual([]);
	});
});

describe('pushWatchedToTrackers telling its held write what it sends', () => {
	it('says what each write sends just before it goes, so a later failure notice can be weighed against it', async () => {
		const order: string[] = [];
		const told: unknown[] = [];
		const d = {
			connected: ['anilist'] as Provider[],
			bearerFor: () => 'bearer',
			updateProgress: vi.fn(async () => {
				order.push('sent');
				return null;
			}),
			runWrite: async <T>(
				_provider: Provider,
				_kitsuId: string,
				attempt: (held: HeldWrite) => Promise<T>,
				fields: readonly WriteField[] = ['progress']
			) =>
				attempt({
					left: () => fields,
					sending: (body) => {
						order.push('told');
						told.push(body);
					}
				})
		};
		await pushWatchedToTrackers(d, 'kitsu-12', 12, 12, true);
		expect(told).toEqual([{ kitsu_id: 'kitsu-12', progress: 12, status: 'completed' }]);
		expect(order).toEqual(['told', 'sent']);
	});
});

describe('two watched episodes of a show, the older slower to find its bearer', () => {
	it('sends the newer episode, and lets the older go', async () => {
		let release!: (bearer: string) => void;
		const slow = new Promise<string>((resolve) => (release = resolve));
		const sent: unknown[] = [];
		const deps = (bearerFor: () => string | Promise<string>) => ({
			connected: ['anilist'] as Provider[],
			bearerFor,
			updateProgress: vi.fn(async (_p: Provider, _b: string, body: unknown) => {
				sent.push(body);
				return null;
			}),
			runWrite: <T>(
				provider: Provider,
				kitsuId: string,
				attempt: (held: HeldWrite) => Promise<T>,
				fields?: readonly WriteField[]
			) => saveWhenTrackerAllows(provider, kitsuId, attempt, fields)
		});
		const older = pushWatchedToTrackers(
			deps(() => slow),
			'kitsu-order-watch',
			5
		);
		await pushWatchedToTrackers(
			deps(() => 'tok'),
			'kitsu-order-watch',
			6
		);
		release('tok');
		await older;
		expect(sent).toEqual([{ kitsu_id: 'kitsu-order-watch', progress: 6 }]);
	});
});
