import { describe, it, expect } from 'vitest';
import { startAvailabilityLookup, type AvailabilityLookupDeps } from './availability-lookup';
import type { AvailabilityAnswer, AvailabilityPatch } from './availability-writeback';
import type { AvailabilityResponse, VersionInfo } from '$lib/api';
import type { PageAvailability } from '$lib/availability/offer';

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
	provider: 'source-a',
	...over
});

/** A lookup whose response the test releases by hand. */
function harness(respond?: () => Promise<PageAvailability>) {
	const applied: AvailabilityPatch[] = [];
	const resolved: boolean[] = [];
	const settledSaid: boolean[] = [];
	/** What the lookup asked to be told when the read once more ends. */
	const ends: (() => void)[] = [];
	const listed: (boolean | null)[] = [];
	const sent: unknown[] = [];
	/** What the lookup asked to be told when a reading lands. */
	const landings: ((again: AvailabilityResponse) => void)[] = [];
	const deps: AvailabilityLookupDeps = {
		check: (args, opts) => {
			sent.push(args);
			if (opts?.onRefill) landings.push(opts.onRefill);
			if (opts?.onRefillEnd) ends.push(opts.onRefillEnd);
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
		setSettled: (s) => settledSaid.push(s),
		setListed: (l) => listed.push(l)
	};
	/** The versions each applied patch carried. */
	const versions = () => applied.map((p) => p.versions);
	return { deps, applied, resolved, listed, versions, sent, landings, settledSaid, ends };
}

const settled = () => new Promise((r) => setTimeout(r, 0));

describe('startAvailabilityLookup, telling the page when its question is sent', () => {
	it('tells the page each time the question is sent, and not once it was cancelled', async () => {
		const h = harness();
		let send: (() => void) | undefined;
		const told: string[] = [];
		const deps: AvailabilityLookupDeps = {
			...h.deps,
			check: (args, opts) => {
				send = opts?.onSent;
				return h.deps.check(args, opts);
			},
			onSent: () => told.push('sent')
		};
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', deps);
		expect(told).toEqual([]);
		send!();
		send!();
		expect(told).toEqual(['sent', 'sent']);
		cancel();
		send!();
		expect(told).toEqual(['sent', 'sent']);
		await settled();
	});
});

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

	it('is settled once answered and the read once more is over, in either order', async () => {
		const h = harness();
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		expect(h.settledSaid).toEqual([false]);
		await settled();
		// Answered, the reading behind it still out.
		expect(h.resolved).toEqual([false, true]);
		expect(h.settledSaid).toEqual([false]);
		h.ends[0]();
		expect(h.settledSaid).toEqual([false, true]);

		const early = harness();
		startAvailabilityLookup(SUBJECT, 'sub', early.deps);
		early.ends[0]();
		expect(early.settledSaid).toEqual([false]);
		await settled();
		expect(early.settledSaid).toEqual([false, true]);
	});

	it('waits out the read once more when writing the answer throws', async () => {
		const h = harness();
		h.deps.apply = () => {
			throw new Error('the page could not take it');
		};
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		// Answered, though the page could not take it; the reading behind
		// it is still out.
		expect(h.resolved).toEqual([false, true]);
		expect(h.settledSaid).toEqual([false]);
		h.ends[0]();
		expect(h.settledSaid).toEqual([false, true]);
	});

	it('is settled when the lookup fails, and says nothing once cancelled', async () => {
		const failed = harness(() => Promise.reject(new Error('down')));
		startAvailabilityLookup(SUBJECT, 'sub', failed.deps);
		await settled();
		expect(failed.settledSaid).toEqual([false, true]);

		const gone = harness();
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', gone.deps);
		cancel();
		gone.ends[0]();
		await settled();
		expect(gone.settledSaid).toEqual([false]);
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
			{ kind: 'uncensored', show_key: 'listing:show-uncensored-1' },
			{ kind: 'standard', show_key: 'listing:show-2' }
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

	it('writes the answer read once more when a reading behind the first lands', async () => {
		// The video sources' check answers ahead of a source still
		// being read, and the check is made once more when the reading
		// lands: the page shows the first answer, then the fuller one.
		const h = harness(() => Promise.resolve(answer({ episode_count: 8 })));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		expect(h.applied).toEqual([{ available: true, count: 8, extraEpisodes: [], versions: [] }]);
		expect(h.landings).toHaveLength(1);

		h.landings[0](answer({ episode_count: 12, extra_episodes: ['11.5'] }));
		expect(h.applied.at(-1)).toEqual({
			available: true,
			count: 12,
			extraEpisodes: ['11.5'],
			versions: []
		});
		expect(h.listed).toEqual([null, true, true]);
		// The question was answered once, by the first answer.
		expect(h.resolved).toEqual([false, true]);
	});

	it('keeps what it has when the answer read once more settles nothing', async () => {
		const h = harness(() => Promise.resolve(answer({ episode_count: 8 })));
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();

		h.landings[0](answer({ available: false, episode_count: null, unsettled: 'unanswered' }));
		expect(h.applied).toHaveLength(1);
		expect(h.listed).toEqual([null, true]);
	});

	it('hands the writeback how far the held-back episodes go, when the answer says', async () => {
		const h = harness(() => Promise.resolve({ ...answer({ episode_count: 8 }), heldUpto: 12 }));
		const answers: AvailabilityAnswer[] = [];
		h.deps.begin = () => (a) => {
			answers.push(a);
			return {};
		};
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		// A landing read as the released answer says nothing of it.
		h.landings[0](answer({ episode_count: 12 }));

		expect(answers.map((a) => a.heldUpto)).toEqual([12, undefined]);
		expect('heldUpto' in answers[1]).toBe(false);
	});

	it('hands the writeback what an offer says past the count, when it says', async () => {
		const offered = {
			alsoPlayable: [{ from: 6, to: 10 }],
			withheld: [{ from: 5, to: 5 }],
			joined: []
		};
		const h = harness(() => Promise.resolve({ ...answer({ episode_count: 4 }), offered }));
		const answers: AvailabilityAnswer[] = [];
		h.deps.begin = () => (a) => {
			answers.push(a);
			return {};
		};
		startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		h.landings[0](answer({ episode_count: 12 }));

		expect(answers[0].offered).toEqual(offered);
		expect('offered' in answers[1]).toBe(false);
	});

	it('writes nothing from a landing once the lookup was cancelled', async () => {
		const h = harness(() => Promise.resolve(answer({ episode_count: 8 })));
		const cancel = startAvailabilityLookup(SUBJECT, 'sub', h.deps);
		await settled();
		cancel();

		h.landings[0](answer({ episode_count: 12 }));
		expect(h.applied).toHaveLength(1);
		expect(h.listed).toEqual([null, true]);
	});
});
