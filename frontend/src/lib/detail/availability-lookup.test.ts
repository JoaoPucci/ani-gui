import { afterEach, describe, it, expect, vi } from 'vitest';
import { startAvailabilityLookup, type AvailabilityLookupDeps } from './availability-lookup';
import type { AvailabilityPatch } from './availability-writeback';
import type { AvailabilityResponse, VersionInfo } from '$lib/api';

const SUBJECT = {
	title: 'Ongoing Show',
	altTitles: ['Ongoing Show JP'],
	episodeCount: 12,
	year: 2019,
	kitsuId: '42',
	status: 'current'
};

const answer = (over: Partial<AvailabilityResponse> = {}): AvailabilityResponse => ({
	available: true,
	episode_count: 4,
	extra_episodes: [],
	episode_count_approximate: false,
	provider: 'hianime',
	...over
});

/** A lookup whose response the test releases by hand. */
function harness(respond?: () => Promise<AvailabilityResponse>) {
	const applied: AvailabilityPatch[] = [];
	const resolved: boolean[] = [];
	const listed: (boolean | null)[] = [];
	const sent: unknown[] = [];
	const deps: AvailabilityLookupDeps = {
		check: (args) => {
			sent.push(args);
			return respond ? respond() : Promise.resolve(answer());
		},
		// Passes the answer through, so the assertions are about the
		// sequence rather than about the writeback's own rules.
		begin: () => (a) => ({
			available: a.available,
			count: a.count,
			extraEpisodes: a.extraEpisodes,
			versions: a.versions,
			...(a.refused ? { refused: true } : {})
		}),
		apply: (p) => applied.push(p),
		setResolved: (r) => resolved.push(r),
		setListed: (l) => listed.push(l)
	};
	/** The versions each applied patch carried. */
	const versions = () => applied.map((p) => p.versions);
	return { deps, applied, resolved, listed, versions, sent };
}

const settled = () => new Promise((r) => setTimeout(r, 0));

describe('startAvailabilityLookup', () => {
	it('asks about the show in the mode it was given', async () => {
		const h = harness();
		startAvailabilityLookup(SUBJECT, 'dub', h.deps);
		await settled();

		expect(h.sent).toEqual([
			{
				title: 'Ongoing Show',
				mode: 'dub',
				alt_titles: ['Ongoing Show JP'],
				episode_count: 12,
				year: 2019,
				kitsu_id: '42',
				status: 'current'
			}
		]);
	});

	it('forwards the subtype axis to the probe', async () => {
		// A cold detail page for a same-title, same-year Movie/OVA
		// collision: the page-load probe was the one caller left
		// subtype-blind, so it could cache and render availability
		// for a format the subtype-aware play request then rejects.
		const h = harness();
		startAvailabilityLookup({ ...SUBJECT, subtype: 'movie' }, 'sub', h.deps);
		await settled();

		expect((h.sent[0] as { subtype?: string }).subtype).toBe('movie');
	});

	it('marks the question open before asking and answered once it lands', async () => {
		const h = harness();
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		expect(h.resolved).toEqual([false]);

		await settled();
		expect(h.resolved).toEqual([false, true]);
	});

	it('writes what the writeback allows', async () => {
		const h = harness(() => Promise.resolve(answer({ episode_count: 9, extra_episodes: ['9.5'] })));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		expect(h.applied).toEqual([
			{ available: true, count: 9, extraEpisodes: ['9.5'], versions: [] }
		]);
	});

	it('establishes nothing when the lookup fails, but stops saying it is open', async () => {
		// A failed lookup is not a verdict — the page keeps whatever it
		// had, and the click handler surfaces the error if the user goes
		// on to ask for something. But the question is over.
		const h = harness(() => Promise.reject(new Error('offline')));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		expect(h.applied).toEqual([]);
		expect(h.resolved).toEqual([false, true]);
	});

	it('establishes nothing from an unsettled answer, but stops saying it is open', async () => {
		// The probe reached the provider and came back without a verdict:
		// the listings it found were dead, or nobody answered for the
		// mode. The answer says `available: false` and means nothing by it — the
		// backend persists nothing either — so the page keeps what it
		// had, exactly as it does when the lookup fails, and the question
		// is still over.
		const h = harness(() =>
			Promise.resolve(answer({ available: false, episode_count: null, unsettled: 'unanswered' }))
		);
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		expect(h.applied).toEqual([]);
		expect(h.listed).toEqual([null]);
		expect(h.resolved).toEqual([false, true]);
	});

	it('reads a refusal by name as the show not being in the catalogue', async () => {
		// The catalogue answered and lists nothing named for the show:
		// Play can only fail, so the page shows it as unavailable — the
		// same patch a settled `available: false` writes, with no count.
		const h = harness(() =>
			Promise.resolve(answer({ available: false, episode_count: null, unsettled: 'refused' }))
		);
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		expect(h.applied).toEqual([
			{ available: false, count: null, extraEpisodes: [], versions: [], refused: true }
		]);
		expect(h.listed).toEqual([null, false]);
		expect(h.resolved).toEqual([false, true]);
	});

	it('hands the writeback whether the answer was a refusal by name', async () => {
		// The page keeps the "not in the catalogue" sentence for a
		// refusal — the title is in neither audio — so the answer says
		// so, and the writeback, which owns the verdict, decides whether
		// it is still this lookup's to write.
		const settledFalse = harness(() =>
			Promise.resolve(answer({ available: false, episode_count: null }))
		);
		startAvailabilityLookup(SUBJECT, 'sub', settledFalse.deps);
		await settled();
		expect(settledFalse.applied).toEqual([
			{ available: false, count: null, extraEpisodes: [], versions: [] }
		]);
	});

	it('establishes nothing from an answer unsettled for any other reason', async () => {
		for (const reason of ['unanswered', 'past_affinity', 'superseded'] as const) {
			const h = harness(() =>
				Promise.resolve(answer({ available: false, episode_count: null, unsettled: reason }))
			);
			startAvailabilityLookup(SUBJECT, 'sub', h.deps);
			await settled();

			expect(h.applied, reason).toEqual([]);
			expect(h.listed, reason).toEqual([null]);
		}
	});

	it('says nothing at all once cancelled', async () => {
		// The page it was asked for has moved on — a different show, a
		// different mode, or gone. Reporting the question answered would
		// be as wrong as writing the answer, because the flag belongs to
		// whichever lookup is current now.
		const h = harness();
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		cancel();
		await settled();

		expect(h.applied).toEqual([]);
		expect(h.resolved).toEqual([false]);
	});

	it('cancels a failed lookup just as quietly', async () => {
		const h = harness(() => Promise.reject(new Error('offline')));
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		cancel();
		await settled();

		expect(h.resolved).toEqual([false]);
	});

	it('opens its writeback ticket before the request goes out', async () => {
		// The ticket records what was true when the question was asked;
		// opening it after the answer is back would compare the row
		// against itself and never notice a re-ask.
		const order: string[] = [];
		const h = harness();
		const deps: AvailabilityLookupDeps = {
			...h.deps,
			begin: () => {
				order.push('begin');
				return (a) => ({ available: a.available });
			},
			check: (args) => {
				order.push('check');
				return h.deps.check(args);
			}
		};
		startAvailabilityLookup(SUBJECT, 'sub', deps);
		await settled();

		expect(order).toEqual(['begin', 'check']);
	});

	it('carries an absent episode count and status through untouched', async () => {
		const h = harness();
		startAvailabilityLookup({ title: 'Bare', altTitles: [], kitsuId: '7' }, 'sub', h.deps);
		await settled();

		expect(h.sent).toEqual([
			{
				title: 'Bare',
				mode: 'sub',
				alt_titles: [],
				episode_count: undefined,
				year: undefined,
				kitsu_id: '7',
				status: undefined
			}
		]);
	});

	it('does not send a background or cache-skipping flag', async () => {
		// This is the interactive page-load lookup: the scraper gate
		// must not refuse it, and it reads through the cache — the
		// re-ask is the one that skips.
		const h = harness();
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		const sent = h.sent[0] as Record<string, unknown>;
		expect(sent.background).toBeUndefined();
		expect(sent.bypass_cache).toBeUndefined();
	});

	it('reports its own verdict apart from what the page keeps, and none when it fails', async () => {
		// A failed lookup leaves the page what it had — the call to
		// action still stands on the earlier answer — but a gate that
		// warms episodes must not read the earlier mode's verdict as
		// this lookup's. So the verdict is reported apart from the
		// patch: unset when the question opens, the answer when it
		// lands, and nothing further when the lookup fails.
		const carried = harness();
		startAvailabilityLookup(SUBJECT, 'sub', carried.deps);
		await settled();
		expect(carried.listed).toEqual([null, true]);

		const absent = harness(() => Promise.resolve(answer({ available: false })));
		startAvailabilityLookup(SUBJECT, 'sub', absent.deps);
		await settled();
		expect(absent.listed).toEqual([null, false]);

		const failed = harness(() => Promise.reject(new Error('down')));
		startAvailabilityLookup(SUBJECT, 'dub', failed.deps);
		await settled();
		expect(failed.listed).toEqual([null]);
	});

	it('publishes the verdict only where the writeback lets this lookup own it', async () => {
		// A cache-bypassing re-ask that answered while this lookup was
		// out owns the verdict: the writeback drops `available` from
		// the patch and the page keeps the re-ask's answer. The warm
		// must follow the same decision — published unconditionally,
		// a cached "listed" would outrun a re-ask that found the show
		// delisted and warm episodes for it.
		const h = harness();
		h.deps.begin = () => (a) => ({ count: a.count, extraEpisodes: a.extraEpisodes });
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		expect(h.listed).toEqual([null]);
	});

	it('runs the two lookups of a mode flip independently', async () => {
		const h = harness();
		const cancelFirst = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		cancelFirst();
		startAvailabilityLookup(SUBJECT, 'dub', h.deps);
		await settled();

		expect(h.sent.map((s) => (s as { mode: string }).mode)).toEqual(['sub', 'dub']);
		// Only the live one wrote, and only it reported the question
		// answered — twice open, once answered.
		expect(h.applied).toHaveLength(1);
		expect(h.resolved).toEqual([false, false, true]);
	});
});

describe('startAvailabilityLookup — cancellation is idempotent', () => {
	it('tolerates being cancelled more than once', async () => {
		const h = harness();
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		cancel();
		cancel();
		await settled();

		expect(h.resolved).toEqual([false]);
	});

	it('a lookup cancelled before it answers aborts its probe', () => {
		let signal: AbortSignal | undefined;
		const h = harness(() => new Promise<AvailabilityResponse>(() => {}));
		const check = h.deps.check;
		h.deps.check = (args, opts) => {
			signal = opts?.signal;
			return check(args, opts);
		};
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		expect(signal).toBeInstanceOf(AbortSignal);
		expect(signal?.aborted).toBe(false);
		cancel();
		expect(signal?.aborted).toBe(true);
	});
});

describe("startAvailabilityLookup — the show's versions", () => {
	it("writes the show's versions with the patch it settles, none when the answer names none", async () => {
		const two: VersionInfo[] = [
			{ kind: 'uncensored', show_key: 'hianime:show-uncensored-1' },
			{ kind: 'standard', show_key: 'hianime:show-2' }
		];
		// Through the patch, so the writeback's ownership holds for the
		// versions as for the count: a cache-bypassing re-ask that
		// answered meanwhile keeps its own.
		const h = harness(() => Promise.resolve(answer({ versions: two })));
		startAvailabilityLookup(SUBJECT, 'dub', h.deps);
		await settled();
		expect(h.versions()).toEqual([two]);

		const plain = harness();
		startAvailabilityLookup(SUBJECT, 'sub', plain.deps);
		await settled();
		expect(plain.versions()).toEqual([[]]);
	});

	it('writes no versions from an answer that settled nothing, a failure, or a cancelled lookup', async () => {
		const versions: VersionInfo[] = [
			{ kind: 'uncensored', show_key: 'a' },
			{ kind: 'standard', show_key: 'b' }
		];
		const unsettled = harness(() =>
			Promise.resolve(answer({ available: false, unsettled: 'past_affinity', versions }))
		);
		startAvailabilityLookup(SUBJECT, 'sub', unsettled.deps);
		const unanswered = harness(() =>
			Promise.resolve(answer({ available: false, unsettled: 'unanswered', versions }))
		);
		startAvailabilityLookup(SUBJECT, 'sub', unanswered.deps);
		const failed = harness(() => Promise.reject(new Error('down')));
		startAvailabilityLookup(SUBJECT, 'sub', failed.deps);
		const cancelled = harness(() => Promise.resolve(answer({ versions })));
		startAvailabilityLookup(SUBJECT, 'sub', cancelled.deps)();
		await settled();
		expect(unsettled.applied).toEqual([]);
		expect(unanswered.applied).toEqual([]);
		expect(failed.applied).toEqual([]);
		expect(cancelled.applied).toEqual([]);
	});

	it('writes a refusal by name as a show with no versions', async () => {
		// A refused pool has no pick, so the page is told the show has
		// no versions along with the verdict.
		const refused = harness(() =>
			Promise.resolve(answer({ available: false, episode_count: null, unsettled: 'refused' }))
		);
		startAvailabilityLookup(SUBJECT, 'dub', refused.deps);
		await settled();
		expect(refused.applied).toEqual([
			{ available: false, count: null, extraEpisodes: [], versions: [], refused: true }
		]);
	});
});

describe('startAvailabilityLookup — extras whose source refuses', () => {
	it('writes no extras while the answer says they cannot play', async () => {
		const h = harness(() =>
			Promise.resolve({
				...answer({ extra_episodes: ['3.5'] }),
				extras_unreachable: true
			} as AvailabilityResponse)
		);
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		expect(h.applied.map((p) => p.extraEpisodes)).toEqual([[]]);
		expect(h.applied.map((p) => p.count)).toEqual([4]);
	});

	it('writes the extras once the answer says they play again', async () => {
		const h = harness(() => Promise.resolve(answer({ extra_episodes: ['3.5'] })));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		expect(h.applied.map((p) => p.extraEpisodes)).toEqual([['3.5']]);
	});
});

describe('startAvailabilityLookup — extras still being read', () => {
	it('asks again while the answer says its extras are unread, and writes them once read', async () => {
		const answers: AvailabilityResponse[] = [
			{ ...answer({ extra_episodes: [] }), extras_unread: true } as AvailabilityResponse,
			{ ...answer({ extra_episodes: [] }), extras_unread: true } as AvailabilityResponse,
			answer({ extra_episodes: ['3.5'] })
		];
		const h = harness(() => Promise.resolve(answers.shift() ?? answer()));
		const waits: number[] = [];
		Object.assign(h.deps, {
			later: (fn: () => void, ms: number) => {
				waits.push(ms);
				queueMicrotask(fn);
				return () => {};
			}
		});
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		for (let i = 0; i < 10; i += 1) await settled();
		expect(h.applied.at(-1)?.extraEpisodes).toEqual(['3.5']);
		expect(h.sent.length).toBe(3);
		expect(waits.length).toBe(2);
	});

	it('stops asking once the lookup is cancelled', async () => {
		const h = harness(() =>
			Promise.resolve({ ...answer(), extras_unread: true } as AvailabilityResponse)
		);
		const pending: (() => void)[] = [];
		Object.assign(h.deps, {
			later: (fn: () => void) => {
				pending.push(fn);
				return () => {};
			}
		});
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		cancel();
		pending.forEach((fn) => fn());
		await settled();
		expect(h.sent.length).toBe(1);
	});
});

describe('startAvailabilityLookup — a re-ask and the writeback', () => {
	it('writes the read extras only where the writeback still gives them to this lookup', async () => {
		// A cap-gate re-ask answered between the first answer and this
		// lookup's own re-ask, and owns the row now: the re-ask's
		// extras are not this lookup's to write.
		const answers: AvailabilityResponse[] = [
			{ ...answer({ extra_episodes: [] }), extras_unread: true } as AvailabilityResponse,
			answer({ extra_episodes: ['3.5'] })
		];
		const h = harness(() => Promise.resolve(answers.shift() ?? answer()));
		// The lookup's ticket, settled again for the re-ask: by then a
		// refresh has claimed every field.
		let settles = 0;
		h.deps.begin = () => (a) => {
			settles += 1;
			return settles === 1
				? {
						available: a.available,
						count: a.count,
						extraEpisodes: a.extraEpisodes,
						versions: a.versions
					}
				: {};
		};
		Object.assign(h.deps, {
			later: (fn: () => void) => {
				queueMicrotask(fn);
				return () => {};
			}
		});
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		for (let i = 0; i < 10; i += 1) await settled();
		expect(h.sent.length).toBe(2);
		expect(settles).toBe(2);
		expect(h.applied.map((p) => p.extraEpisodes)).toEqual([[]]);
	});
});

describe('startAvailabilityLookup — the re-ask, every way it can end', () => {
	const unread = () => ({ ...answer(), extras_unread: true }) as AvailabilityResponse;

	afterEach(() => {
		vi.useRealTimers();
	});

	it('waits on a timer of its own, and a cancel clears it', async () => {
		vi.useFakeTimers();
		const h = harness(() => Promise.resolve(unread()));
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await vi.advanceTimersByTimeAsync(0);
		cancel();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.sent.length).toBe(1);
	});

	it('asks at each wait, and stops after the last', async () => {
		vi.useFakeTimers();
		const h = harness(() => Promise.resolve(unread()));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(h.sent.length).toBe(4);
		expect(h.applied.length).toBe(1);
	});

	it('keeps the first answer when a re-ask fails, or settles nothing', async () => {
		for (const again of [
			() => Promise.reject(new Error('down')),
			() => Promise.resolve({ ...answer(), unsettled: 'unanswered' } as AvailabilityResponse)
		]) {
			let first = true;
			const h = harness(() => {
				if (!first) return again();
				first = false;
				return Promise.resolve(unread());
			});
			Object.assign(h.deps, {
				later: (fn: () => void) => {
					queueMicrotask(fn);
					return () => {};
				}
			});
			startAvailabilityLookup(SUBJECT, 'sub', h.deps);
			for (let i = 0; i < 10; i += 1) await settled();
			expect(h.sent.length).toBe(2);
			expect(h.applied.length).toBe(1);
		}
	});

	it('writes nothing when cancelled while a re-ask is out', async () => {
		let release!: (r: AvailabilityResponse) => void;
		let first = true;
		const h = harness(() => {
			if (!first) return new Promise((r) => (release = r));
			first = false;
			return Promise.resolve(unread());
		});
		Object.assign(h.deps, {
			later: (fn: () => void) => {
				queueMicrotask(fn);
				return () => {};
			}
		});
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		for (let i = 0; i < 5; i += 1) await settled();
		cancel();
		release(answer({ extra_episodes: ['3.5'] }));
		for (let i = 0; i < 5; i += 1) await settled();
		expect(h.applied.length).toBe(1);
	});
});
