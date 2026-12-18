import { describe, it, expect, vi } from 'vitest';

import {
	createApproximateCollector,
	retryApproximateCaps,
	rowWorthRetrying,
	type ApproximateRow
} from './approximate-retry';
import type { KitsuAnimeRef } from '$lib/api';

import type { ApproximateRetryDeps } from './approximate-retry';
function ref(id: string): KitsuAnimeRef {
	return {
		id,
		canonical_title: `Show ${id}`,
		titles: {},
		abbreviated_titles: [],
		slug: `show-${id}`,
		synopsis: null,
		poster_image: null,
		cover_image: null,
		episode_count: 26,
		status: 'finished',
		start_date: '2019-01-01',
		end_date: null,
		subtype: 'TV',
		age_rating: null,
		popularity_rank: null,
		average_rating: null
	};
}

const row = (id: string): ApproximateRow => ({ entryId: id, match: ref(id) });

/** A `wait` that records what it was asked for and returns instantly. */
function fakeClock() {
	const waited: number[] = [];
	return {
		waited,
		wait: async (ms: number) => {
			waited.push(ms);
		}
	};
}

/** Availability answers, in order, keyed by the number of times a row
 *  has been probed. Anything past the end repeats the last entry. */
function answers(...seq: ({ count: number | null; approximate: boolean } | 'reject')[]) {
	const probes: string[] = [];
	const modes: string[] = [];
	const per = new Map<string, number>();
	const fetchAvailability = vi.fn<NonNullable<ApproximateRetryDeps['fetchAvailability']>>(
		async (match: KitsuAnimeRef, mode: 'sub' | 'dub') => {
			probes.push(match.id);
			modes.push(mode);
			const n = per.get(match.id) ?? 0;
			per.set(match.id, n + 1);
			const a = seq[Math.min(n, seq.length - 1)];
			if (a === 'reject') throw new Error('probe failed');
			return { episode_count: a.count, episode_count_approximate: a.approximate };
		}
	);
	return { probes, modes, fetchAvailability };
}

const clockless = async () => {};

const exact = (count: number) => ({ count, approximate: false });
const stillApproximate = (count: number) => ({ count, approximate: true });

describe('retryApproximateCaps', () => {
	it('climbs a fixed ladder rather than reading the gate off the answers', async () => {
		const clock = fakeClock();
		const { fetchAvailability, probes } = answers(stillApproximate(13));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			backoffMs: [500, 30_000, 60_000]
		});

		// The first step is short because the overwhelmingly common
		// cause is a detail fetch that failed once with the gate
		// admitting throughout — the backend sets the same unconfirmed
		// flag for that as for a refusal, and the breaker only opens on
		// the third consecutive failure. The later steps carry the row
		// past the 60 s breaker cooldown for the case where it really
		// was refused. Neither step claims to know which happened.
		expect(clock.waited).toEqual([500, 30_000, 60_000]);
		expect(probes).toEqual(['a', 'a', 'a']);
	});

	it('uses the shipped ladder, and enough of it to outlast a breaker cooldown', async () => {
		const clock = fakeClock();
		const { fetchAvailability } = answers(stillApproximate(13));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait
		});

		// Pins the DEFAULT, which is what ships — the cases below hand
		// in their own ladder and would keep passing if this one were
		// flattened.
		expect(clock.waited).toEqual([500, 30_000, 60_000, 120_000]);

		// And the property the last step exists for. A row is dropped
		// for good once its attempts run out, so the final one has to
		// land after the worst case the gate can impose: a competing
		// half-open trial admitted at the 60 s BREAKER_COOLDOWN
		// boundary blocks every other caller until it goes stale
		// HALF_OPEN_TRIAL_STALE (90 s) later. A ladder ending at 90.5 s
		// gets that attempt refused and abandons the row with its wrong
		// cap for the session.
		const arrivesAt = clock.waited.reduce<number[]>(
			(acc, ms) => [...acc, (acc.at(-1) ?? 0) + ms],
			[]
		);
		expect(arrivesAt.at(-1)).toBeGreaterThan(60_000 + 90_000);
	});

	it('gives every row the same first step regardless of what came before', async () => {
		const clock = fakeClock();
		let n = 0;
		const fetchAvailability = async () => {
			n++;
			return n === 1
				? { episode_count: 13, episode_count_approximate: true }
				: { episode_count: 12, episode_count_approximate: false };
		};

		await retryApproximateCaps([row('a'), row('b'), row('c')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			backoffMs: [500, 30_000, 60_000],
			maxAttempts: 1
		});

		// Row a's unconfirmed answer must not push row b onto a longer
		// step, and row b's confirmed one must not shorten row c's:
		// neither answer is evidence about the gate, so a row's wait
		// depends only on its own attempt count.
		expect(clock.waited).toEqual([500, 500, 500]);
	});

	it('repeats the last step once the ladder runs out', async () => {
		const clock = fakeClock();
		const { fetchAvailability } = answers(stillApproximate(13));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			backoffMs: [500, 30_000],
			maxAttempts: 4
		});

		expect(clock.waited).toEqual([500, 30_000, 30_000, 30_000]);
	});

	it('publishes a cap only once the retry comes back exact', async () => {
		const clock = fakeClock();
		const { fetchAvailability } = answers(exact(12));
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined,
			wait: clock.wait
		});

		expect(onRefined).toHaveBeenCalledTimes(1);
		expect(onRefined).toHaveBeenCalledWith('a', 12, false);
	});

	it('does not republish a cap that came back approximate again', async () => {
		const clock = fakeClock();
		const { fetchAvailability } = answers(stillApproximate(13));
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined,
			wait: clock.wait,
			maxAttempts: 2
		});

		// Publishing an equally-unconfirmed number would churn the card
		// without making it any more trustworthy. The retry only ever
		// tightens an unconfirmed cap into a confirmed one.
		expect(onRefined).not.toHaveBeenCalled();
	});

	it('probes one row at a time', async () => {
		const clock = fakeClock();
		let inFlight = 0;
		let peak = 0;
		const fetchAvailability = vi.fn<NonNullable<ApproximateRetryDeps['fetchAvailability']>>(
			async () => {
				inFlight++;
				peak = Math.max(peak, inFlight);
				await Promise.resolve();
				inFlight--;
				return { episode_count: 12, episode_count_approximate: false };
			}
		);

		await retryApproximateCaps([row('a'), row('b'), row('c')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait
		});

		// The breaker admits exactly one half-open trial per cooldown.
		// Firing every approximate row at once spends that single slot
		// on one of them and gets the rest refused all over again.
		expect(peak).toBe(1);
		expect(fetchAvailability).toHaveBeenCalledTimes(3);
	});

	it('gives up on a row after the attempt budget', async () => {
		const clock = fakeClock();
		const { fetchAvailability, probes } = answers(stillApproximate(13));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			maxAttempts: 3
		});

		// An upstream that stays refused is not going to be talked round
		// by a fourth ask; the click path revalidates anyway.
		expect(probes).toEqual(['a', 'a', 'a']);
	});

	it('keeps retrying after a probe rejects, and publishes nothing', async () => {
		const clock = fakeClock();
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();
		const { fetchAvailability, probes } = answers('reject', exact(12));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined,
			wait: clock.wait,
			maxAttempts: 3
		});

		expect(probes).toEqual(['a', 'a']);
		expect(onRefined).toHaveBeenCalledWith('a', 12, false);
	});

	it('stops as soon as it is cancelled', async () => {
		const clock = fakeClock();
		let cancelled = false;
		const { fetchAvailability, probes } = answers(exact(12));

		await retryApproximateCaps([row('a'), row('b'), row('c')], {
			fetchAvailability: async (m, mode) => {
				cancelled = true;
				return fetchAvailability(m, mode);
			},
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			cancelled: () => cancelled
		});

		// The home route mounts and unmounts freely; a retry loop that
		// outlives its page keeps probing the provider for a strip nobody
		// is looking at.
		expect(probes).toEqual(['a']);
	});

	it('does not publish an answer that landed after teardown', async () => {
		const clock = fakeClock();
		let cancelled = false;
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();

		await retryApproximateCaps([row('a')], {
			// The route tears down while this probe is in flight — the
			// window the teardown scenario cannot reach, since it
			// unmounts during the preceding wait.
			fetchAvailability: async () => {
				cancelled = true;
				return { episode_count: 12, episode_count_approximate: false };
			},
			mode: 'sub',
			onRefined,
			wait: clock.wait,
			cancelled: () => cancelled
		});

		// Publishing here writes to an unmounted component's state and
		// sends rowReady after a Kitsu episode fetch for a page that no
		// longer exists.
		expect(onRefined).not.toHaveBeenCalled();
	});

	it('skips a row whose cap a click already settled', async () => {
		const clock = fakeClock();
		const { fetchAvailability, probes } = answers(exact(12));

		await retryApproximateCaps([row('a'), row('b')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait,
			shouldRetry: (id) => id !== 'a'
		});

		// A click runs its own interactive lookup, which the gate never
		// refuses. That answer is already exact, so re-probing the row
		// spends a scraper slot to learn nothing.
		expect(probes).toEqual(['b']);
	});

	it('rechecks the skip after the wait, not only before it', async () => {
		const { fetchAvailability, probes } = answers(exact(12));
		let settled = false;

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			// The wait is where a click lands: the later ladder steps are
			// 30 and 60 seconds long, and a user who clicks the card in
			// that window gets an exact cap from their own interactive
			// lookup. Checking only before the wait spends a scraper slot
			// re-asking a question that has since been answered — and a
			// failure on that probe counts toward the breaker.
			wait: async () => {
				settled = true;
			},
			shouldRetry: () => !settled
		});

		expect(probes).toEqual([]);
	});

	it('does not publish for a row removed while the probe was in flight', async () => {
		const { fetchAvailability } = answers(exact(12));
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();
		let present = true;

		await retryApproximateCaps([row('a')], {
			// The user deletes the card while this request is out. The
			// route stays mounted, so cancellation does not fire — only
			// the membership check can catch it, and it has to run
			// again on the way out.
			fetchAvailability: async (m, mode) => {
				present = false;
				return fetchAvailability(m, mode);
			},
			mode: 'sub',
			onRefined,
			wait: clockless,
			shouldRetry: () => present
		});

		// Publishing sends the cap through rowReady, which reads the
		// page's historyById map — never rebuilt after the initial
		// load — and fetches Kitsu episodes for the removed entry.
		expect(onRefined).not.toHaveBeenCalled();
	});

	it('probes under the configured mode', async () => {
		const clock = fakeClock();
		const { fetchAvailability, modes } = answers(exact(12));

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'dub',
			onRefined: () => {},
			wait: clock.wait
		});

		// A dub user probed under 'sub' reads a playable count for a
		// track they are not watching — the same mismatch the loader's
		// getMode gate exists to prevent.
		expect(modes).toEqual(['dub']);
	});

	it('does nothing at all when no row came back approximate', async () => {
		const clock = fakeClock();
		const fetchAvailability = vi.fn<NonNullable<ApproximateRetryDeps['fetchAvailability']>>();

		await retryApproximateCaps([], {
			fetchAvailability,
			mode: 'sub',
			onRefined: () => {},
			wait: clock.wait
		});

		expect(fetchAvailability).not.toHaveBeenCalled();
		expect(clock.waited).toEqual([]);
	});

	it('treats a countless answer as no answer', async () => {
		const clock = fakeClock();
		const onRefined = vi.fn<NonNullable<ApproximateRetryDeps['onRefined']>>();
		const { fetchAvailability, probes } = answers({ count: null, approximate: false });

		await retryApproximateCaps([row('a')], {
			fetchAvailability,
			mode: 'sub',
			onRefined,
			wait: clock.wait,
			maxAttempts: 2
		});

		// `approximate: false` with no count is not a confirmed cap — it
		// is the absence of one, and publishing it would overwrite the
		// card's match.episode_count fallback with nothing.
		expect(onRefined).not.toHaveBeenCalled();
		expect(probes).toEqual(['a', 'a']);
	});

	it("asks about each row in its show's own audio, the mode the default", async () => {
		const { modes, probes, fetchAvailability } = answers({ count: 12, approximate: false });
		const clock = fakeClock();
		await retryApproximateCaps([row('dubbed'), row('plain')], {
			fetchAvailability,
			mode: 'sub',
			modeFor: (kitsuId, fallback) => (kitsuId === 'dubbed' ? 'dub' : fallback),
			onRefined: () => {},
			wait: clock.wait,
			backoffMs: [0]
		});
		const asked = probes.map((id, i) => [id, modes[i]]);
		expect(asked).toContainEqual(['dubbed', 'dub']);
		expect(asked).toContainEqual(['plain', 'sub']);
	});

	it('goes on with the other rows, and asks a row again, when publishing its cap throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { fetchAvailability, probes } = answers(exact(12));
			const refined: [string, number][] = [];
			let throwing = true;
			await expect(
				retryApproximateCaps([row('a'), row('b')], {
					fetchAvailability,
					mode: 'sub',
					wait: clockless,
					onRefined: (id, count) => {
						if (id === 'a' && throwing) {
							throwing = false;
							throw new Error('page gone');
						}
						refined.push([id, count]);
					}
				})
			).resolves.toBeUndefined();
			expect(refined).toEqual([
				['b', 12],
				['a', 12]
			]);
			expect(probes).toEqual(['a', 'b', 'a']);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('asks a row it cannot tell is settled, going on, when the check throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { fetchAvailability } = answers(exact(12));
			const refined: string[] = [];
			await expect(
				retryApproximateCaps([row('a')], {
					fetchAvailability,
					mode: 'sub',
					wait: clockless,
					shouldRetry: () => {
						throw new Error('history unreadable');
					},
					onRefined: (id) => refined.push(id)
				})
			).resolves.toBeUndefined();
			expect(refined).toEqual(['a']);
			expect(logged).toHaveBeenCalled();
		} finally {
			logged.mockRestore();
		}
	});

	it('goes on, and ends, when the cancellation check or the wait throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			for (const broken of ['cancelled', 'wait'] as const) {
				logged.mockClear();
				const { fetchAvailability } = answers(stillApproximate(13), exact(12));
				const refined: string[] = [];
				await expect(
					retryApproximateCaps([row('a')], {
						fetchAvailability,
						mode: 'sub',
						wait: broken === 'wait' ? () => Promise.reject(new Error('timer gone')) : clockless,
						backoffMs: [1],
						maxAttempts: 2,
						cancelled:
							broken === 'cancelled'
								? () => {
										throw new Error('route unreadable');
									}
								: undefined,
						onRefined: (id) => refined.push(id)
					})
				).resolves.toBeUndefined();
				expect(refined).toEqual(['a']);
				expect(logged).toHaveBeenCalled();
			}
		} finally {
			logged.mockRestore();
		}
	});

	it('sits a failed wait out on a timer of its own, so the ladder keeps its pace', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { fetchAvailability, probes } = answers(exact(12));
			const done = retryApproximateCaps([row('a')], {
				fetchAvailability,
				mode: 'sub',
				wait: () => Promise.reject(new Error('timer gone')),
				onRefined: () => {}
			});
			await vi.advanceTimersByTimeAsync(499);
			expect(probes).toEqual([]);
			await vi.advanceTimersByTimeAsync(1);
			expect(probes).toEqual(['a']);
			await expect(done).resolves.toBeUndefined();
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});

	it('does not ask about a show whose audio cannot be read, saying why each time', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const { fetchAvailability, modes, probes } = answers(exact(12));
			const refined: string[] = [];
			await retryApproximateCaps([row('a'), row('b')], {
				fetchAvailability,
				mode: 'dub',
				wait: clockless,
				modeFor: (id) => {
					if (id === 'a') throw new Error('preferences gone');
					return 'sub';
				},
				onRefined: (id) => refined.push(id)
			});
			// Asked in another audio, a count would be published as
			// confirmed for a show it may not fit.
			expect(refined).toEqual(['b']);
			expect(probes).toEqual(['b']);
			expect(modes).toEqual(['sub']);
			expect(logged).toHaveBeenCalled();
			for (const [said] of logged.mock.calls) expect(said).toMatch(/audio could not be read/);
		} finally {
			logged.mockRestore();
		}
	});
});

describe('createApproximateCollector', () => {
	it('keeps only the rows whose count arrived unconfirmed', () => {
		const c = createApproximateCollector();
		const a = ref('a');
		const b = ref('b');

		c.record('hist-a', a, true);
		c.record('hist-b', b, false);

		expect(c.rows).toEqual([{ entryId: 'hist-a', match: a }]);
	});

	it('starts empty and stays empty when nothing was refused', () => {
		const c = createApproximateCollector();
		expect(c.rows).toEqual([]);
		c.record('hist-a', ref('a'), false);
		expect(c.rows).toEqual([]);
	});
});

describe('rowWorthRetrying', () => {
	const ids = (...v: string[]) => new Set(v);

	it('drops a row the user deleted while the retry was waiting', () => {
		// Deleting a card, or clearing the strip, leaves the route
		// mounted — so cancellation does not cover this. A dropped row
		// would keep spending scraper-gate slots, and a confirmed
		// answer would reach rowReady and fetch Kitsu episodes for an
		// entry that no longer exists.
		expect(rowWorthRetrying('gone', ids('other'), {})).toBe(false);
	});

	it('drops a row whose cap a click already confirmed', () => {
		expect(rowWorthRetrying('a', ids('a'), { a: false })).toBe(false);
	});

	it('keeps a row still in history whose cap is still unconfirmed', () => {
		expect(rowWorthRetrying('a', ids('a'), { a: true })).toBe(true);
	});

	it('keeps a row with no cap recorded yet', () => {
		// Absent is not confirmed. Treating it as settled would drop
		// rows before their first retry ever ran.
		expect(rowWorthRetrying('a', ids('a'), {})).toBe(true);
	});

	it('does not spend an attempt on a probe the pacer refused', async () => {
		// A refusal is not an answer — nobody asked the provider anything.
		// Spending one of the few attempts on it is worse than wasted:
		// while the breaker is recovering it admits a single probe at a
		// time, so the attempt that went to a refusal was a slot taken
		// from a row that would have got a real answer.
		//
		// Refused twice, then answered. With refusals counting, the
		// third ask is the last and the row would be dropped whatever
		// it said; only by not counting them does the confirmed cap
		// ever get published.
		const answers = [
			{ episode_count: 5, episode_count_approximate: true, gate_refused: true },
			{ episode_count: 5, episode_count_approximate: true, gate_refused: true },
			{ episode_count: 5, episode_count_approximate: true, gate_refused: true },
			{ episode_count: 4, episode_count_approximate: false }
		];
		const refined: [string, number][] = [];
		await retryApproximateCaps([{ entryId: 'e1', match: ref('42') }], {
			fetchAvailability: async () => answers.shift() ?? null,
			mode: 'sub',
			onRefined: (id, count) => refined.push([id, count]),
			wait: async () => {},
			maxAttempts: 2
		});

		expect(refined).toEqual([['e1', 4]]);
	});

	it('climbs the ladder while refusals repeat, and still gives up', async () => {
		// Not charging a refusal an attempt must not also freeze the
		// wait. Sharing one counter did exactly that: the backoff index
		// stayed at 0 and the budget never ran down, so a row facing a
		// refusing pacer re-probed every 500ms for as long as the route
		// lived — piling contention onto the breaker that was refusing
		// it. The wait has to climb even when the budget does not.
		const waits: number[] = [];
		const refused = {
			episode_count: 9,
			episode_count_approximate: true,
			gate_refused: true
		};
		await retryApproximateCaps([{ entryId: 'e1', match: ref('42') }], {
			fetchAvailability: async () => refused,
			mode: 'sub',
			onRefined: () => {},
			wait: async (ms) => {
				waits.push(ms);
			},
			backoffMs: [1, 2, 3],
			maxAttempts: 2
		});

		// Strictly climbing, then holding at the top — and terminating,
		// which is the other half: reaching this line at all means the
		// loop ended rather than spinning.
		expect(waits.slice(0, 3)).toEqual([1, 2, 3]);
		expect(waits.length).toBeLessThan(12);
	});

	it('does not spend an attempt when the probe never answered at all', async () => {
		// There are two places the pacer can refuse, and only the later
		// one comes back as a 200 carrying the flag. When the breaker is
		// already open the SEARCH is refused first, and the backend
		// surfaces that as a transport error — so the probe throws and
		// this side sees `null`, indistinguishable from the backend
		// being down.
		//
		// It does not need to be distinguishable. The budget counts
		// ANSWERS, and none of these is one; the ladder is what bounds
		// the loop. Three failures then an exact answer, on a budget of
		// two.
		let failuresLeft = 3;
		const refined: [string, number][] = [];
		await retryApproximateCaps([{ entryId: 'e1', match: ref('42') }], {
			fetchAvailability: async () => {
				if (failuresLeft-- > 0) throw new Error('503 gate refused the search');
				return { episode_count: 4, episode_count_approximate: false };
			},
			mode: 'sub',
			onRefined: (id, count) => refined.push([id, count]),
			wait: async () => {},
			maxAttempts: 2
		});

		expect(refined).toEqual([['e1', 4]]);
	});
});
