import { describe, it, expect, vi, afterEach } from 'vitest';

import { CHECK_BOUND_MS } from '$lib/availability/check-bound';
import {
	capGateAnswerFrom,
	createCapGateProbe,
	type CapGateAnswer,
	type CapGateProbeDeps,
	type CapGateRefresh
} from './cap-gate-probe';

/** Drain the microtask queue. Counting `await Promise.resolve()`
 *  ticks is brittle — the settle path runs through then/catch/finally
 *  and the depth is an implementation detail, not the behaviour. */
const flush = () => new Promise<void>((r) => setTimeout(r, 0));

/** A probe whose resolution the test controls. */
function deferredProbe() {
	let release!: (answer: CapGateAnswer | null) => void;
	let reject!: (e: unknown) => void;
	const calls: number[] = [];
	const probe = () => {
		calls.push(calls.length + 1);
		return new Promise<CapGateAnswer | null>((res, rej) => {
			release = res;
			reject = rej;
		});
	};
	return {
		calls,
		probe,
		// The catalogue answered — possibly without a number. Distinct
		// from `fail()`, which is not being able to ask at all. The
		// common case is a show that is there with no specials, so
		// that is the default and cases override what they are about.
		release: (count: number | null, approximate = false, rest: Partial<CapGateAnswer> = {}) =>
			release({ count, approximate, available: true, extraEpisodes: [], versions: [], ...rest }),
		fail: () => reject(new Error('probe failed'))
	};
}

function harness(probe: () => Promise<CapGateAnswer | null>) {
	const cleared: { episode: number; count: number }[] = [];
	const stillGated: number[] = [];
	const failed: number[] = [];
	const failedRefreshes: (CapGateRefresh | null)[] = [];
	const stillGatedCounts: (number | null)[] = [];
	const superseded: number[] = [];
	/** Every refresh the controller judged safe to write, in order,
	 *  from whichever outcome delivered it. */
	const refreshes: CapGateRefresh[] = [];
	/** What the answer will be about: the show the strip is on AND the
	 *  audio mode. Both routes reuse one component across shows, and
	 *  the mode arrives asynchronously from settings — so either can
	 *  move under an in-flight lookup. */
	const showing = { id: 'show-a', mode: 'sub' };
	const gate = createCapGateProbe({
		probe,
		currentContext: () => `${showing.id}:${showing.mode}`,
		onCleared: (episode, count, refresh) => {
			cleared.push({ episode, count });
			refreshes.push(refresh);
		},
		onStillGated: (episode, refresh) => {
			stillGated.push(episode);
			stillGatedCounts.push(refresh.count);
			refreshes.push(refresh);
		},
		onFailed: (episode, refresh) => {
			failed.push(episode);
			failedRefreshes.push(refresh);
		},
		onSuperseded: (episode) => superseded.push(episode)
	});
	return {
		gate,
		cleared,
		stillGated,
		stillGatedCounts,
		refreshes,
		failed,
		failedRefreshes,
		superseded,
		showing
	};
}

describe('createCapGateProbe', () => {
	it('hands the route a refusal by name with the refresh', async () => {
		// The route words its notice by it: a refused title is in no
		// audio, so it must not be sent to the other one.
		const { gate, refreshes } = harness(async () => ({
			count: null,
			approximate: false,
			available: false,
			extraEpisodes: [],
			versions: [],
			refused: true
		}));
		gate.request(5);
		await flush();
		expect(refreshes.at(-1)?.refused).toBe(true);
	});

	it('plays the episode when the fresh count now reaches it', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated } = harness(d.probe);

		gate.request(5);
		d.release(7);
		await flush();

		// The click already said the user wants to watch it; the stale
		// cap was the only obstacle, and it is gone.
		expect(cleared).toEqual([{ episode: 5, count: 7 }]);
		expect(stillGated).toEqual([]);
	});

	it('reports still-gated when the fresh count is exactly one short', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated } = harness(d.probe);

		gate.request(5);
		d.release(4);
		await flush();

		expect(cleared).toEqual([]);
		expect(stillGated).toEqual([5]);
	});

	it('clears on a count that lands exactly on the episode', async () => {
		// The boundary the whole gate turns on: a playable count of 5
		// means episode 5 IS streamable.
		const d = deferredProbe();
		const { gate, cleared } = harness(d.probe);

		gate.request(5);
		d.release(5);
		await flush();

		expect(cleared).toEqual([{ episode: 5, count: 5 }]);
	});

	it('refuses to clear on a count the backend could not confirm', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated, failed } = harness(d.probe);

		gate.request(5);
		// Reaches the episode, but came from the search hit rather than
		// the per-show fetch: it counts half-episodes as whole ones and
		// can read one high. Clearing on it starts resolving an episode
		// that does not exist.
		d.release(7, true);
		await flush();

		expect(cleared).toEqual([]);
		// And it is not a catalogue verdict either. The per-show fetch
		// is what would have said whether this episode is there, and it
		// is the thing that did not answer — so "still not in the
		// catalogue" asserts exactly what went unestablished.
		expect(stillGated).toEqual([]);
		expect(failed).toEqual([5]);
	});

	it('has nothing to hand back when the lookup could not be made', async () => {
		const d = deferredProbe();
		const { gate, failed, failedRefreshes } = harness(d.probe);

		gate.request(5);
		d.fail();
		await flush();

		// Offline or rate-limited: no answer at all, so nothing about
		// the show was established. Distinct from the case above, where
		// half of one arrived.
		expect(failed).toEqual([5]);
		expect(failedRefreshes).toEqual([null]);
	});

	it('separates a failed lookup from a confirmed short count', async () => {
		const d = deferredProbe();
		const { gate, stillGated, failed } = harness(d.probe);

		gate.request(5);
		d.fail();
		await flush();

		// Offline, rate-limited or a backend error means we could not
		// ask — saying "still not in the catalogue" claims a fact
		// nobody established.
		expect(stillGated).toEqual([]);
		expect(failed).toEqual([5]);
	});

	it('reports still-gated when the probe cannot answer', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated } = harness(d.probe);

		gate.request(5);
		d.release(null);
		await flush();

		// A countless answer is not permission to play — it is the
		// absence of one.
		expect(cleared).toEqual([]);
		expect(stillGated).toEqual([5]);
	});

	it('says nothing was learned when the probe rejects', async () => {
		const d = deferredProbe();
		const { gate, cleared, failed } = harness(d.probe);

		gate.request(5);
		d.fail();
		await flush();

		// Silence is what makes the current tile feel broken; a failed
		// re-ask still has to say something — just not something about
		// the catalogue.
		expect(cleared).toEqual([]);
		expect(failed).toEqual([5]);
	});

	it('does not play the old show when the answer lands after a move', async () => {
		const d = deferredProbe();
		const { gate, cleared, superseded, showing } = harness(d.probe);

		gate.request(5);
		// Both routes reuse one component across shows: the user leaves
		// for another title while the lookup is out, and the strip on
		// screen is now a different show's.
		showing.id = 'show-b';
		d.release(7);
		await flush();

		// Playing episode 5 here would start the WRONG show's episode 5
		// — the count belongs to the title the user walked away from.
		expect(cleared).toEqual([]);
		expect(superseded).toEqual([5]);
	});

	it('says nothing about the catalogue when the strip moved on', async () => {
		const d = deferredProbe();
		const { gate, stillGated, failed, superseded, showing } = harness(d.probe);

		gate.request(5);
		showing.id = 'show-b';
		d.release(4);
		await flush();

		// "Still not in the catalogue" would be a claim about a show the
		// user is no longer looking at, attached to an episode number
		// that means something else on this screen. The page still has
		// to hear back, though, or it stays blocked forever.
		expect(stillGated).toEqual([]);
		expect(failed).toEqual([]);
		expect(superseded).toEqual([5]);
	});

	it('does not apply a sub answer once the mode has settled to dub', async () => {
		const d = deferredProbe();
		const { gate, cleared, superseded, showing } = harness(d.probe);

		gate.request(5);
		// Settings arrive after the page does, so a click landing in
		// that gap asks with the fallback mode and the real one turns
		// up while the answer is out.
		showing.mode = 'dub';
		d.release(7);
		await flush();

		// the provider catalogues sub and dub separately and dub lags, so a
		// sub count of 7 unlocking dub episode 5 resolves something the
		// dub catalogue does not have. Same show, different question.
		expect(cleared).toEqual([]);
		expect(superseded).toEqual([5]);
	});

	it('does not hand a click in dub the sub lookup still out', async () => {
		// A click in sub sends the lookup; settings land on dub while it
		// is out, and a click there asks about dub. Joining the sub
		// lookup would answer that click with the sub count — and its
		// context check would pass, since the context is dub's again by
		// the time the answer lands.
		const answers: ((a: CapGateAnswer | null) => void)[] = [];
		const asked: string[] = [];
		const h = harness(() => {
			asked.push(h.showing.mode);
			return new Promise<CapGateAnswer | null>((r) => answers.push(r));
		});
		h.gate.request(5);
		h.showing.mode = 'dub';
		h.gate.request(6);
		expect(asked).toEqual(['sub', 'dub']);

		const answer = (count: number) => ({
			count,
			approximate: false,
			available: true,
			extraEpisodes: [],
			versions: []
		});
		// The sub answer reaches episode 6, and lands while the page is in dub.
		answers[0](answer(12));
		await flush();
		expect(h.cleared).toEqual([]);
		expect(h.refreshes).toEqual([]);
		expect(h.superseded).toEqual([5]);
		expect(h.gate.isProbing(6)).toBe(true);
		// The sub answer settling leaves the dub lookup the one a later
		// dub click joins.
		h.gate.request(4);
		expect(asked).toEqual(['sub', 'dub']);

		// The dub answer is the one episode 6 is judged against.
		answers[1](answer(4));
		await flush();
		expect(h.cleared).toEqual([{ episode: 4, count: 4 }]);
		expect(h.stillGated).toEqual([6]);
		expect(h.stillGatedCounts).toEqual([4]);
	});

	it('hands back a confirmed short count so the strip can correct itself', async () => {
		const d = deferredProbe();
		const { gate, stillGated, stillGatedCounts } = harness(d.probe);

		gate.request(9);
		// LOWER than what the page is showing — the provider pulled an
		// episode, or corrected its metadata. The tiles between the two
		// caps are enabled on a number that is no longer true, and
		// clicking one resolves nothing.
		d.release(6);
		await flush();

		expect(stillGated).toEqual([9]);
		expect(stillGatedCounts).toEqual([6]);
	});

	it('carries the catalogue verdict when the show is no longer listed', async () => {
		const d = deferredProbe();
		const { gate, refreshes } = harness(d.probe);

		gate.request(5);
		// The provider delisted the show, or the resolver corrected which
		// title it had matched. A false verdict is always definite —
		// a search that could not be completed is an error, not a no.
		d.release(null, false, { available: false });
		await flush();

		// Without this the page keeps the availability it was told at
		// mount, so every episode stays enabled and every click starts
		// a resolution against a show that is not there.
		//
		// The cap comes back as 0 rather than null. Null is the routes'
		// word for "no cap known", which `beyondPlayable` reads as
		// UNBOUNDED — the opposite of what a delisted show means. A
		// confirmed absence is a cap of zero.
		expect(refreshes).toEqual([{ available: false, count: 0, extraEpisodes: [], versions: [] }]);
	});

	it('caps at zero when the catalogue confirms it has no whole episodes', async () => {
		const d = deferredProbe();
		const { gate, refreshes } = harness(d.probe);

		gate.request(5);
		// The show is listed and the per-show fetch answered — it just
		// has no integer episode tags. That is a fact about the
		// catalogue, not a gap in what we learned.
		d.release(null, false, { available: true, extraEpisodes: ['1.5'] });
		await flush();

		// Leaving the page's previous cap in place would keep every
		// tile under it playable against a row that now says none of
		// them exist.
		expect(refreshes).toEqual([
			{ available: true, count: 0, extraEpisodes: ['1.5'], versions: [] }
		]);
	});

	it('carries refreshed extras so the strip picks up specials', async () => {
		const d = deferredProbe();
		const { gate, refreshes } = harness(d.probe);

		gate.request(9);
		d.release(6, false, { extraEpisodes: ['4.5'] });
		await flush();

		// The strip splices non-integer tags in at their numeric
		// position. A special catalogued since the page loaded is
		// invisible until this list is replaced — and one that was
		// pulled stays on screen and playable.
		expect(refreshes).toEqual([
			{ available: true, count: 6, extraEpisodes: ['4.5'], versions: [] }
		]);
	});

	it("carries the pick's versions so the page offers what the fresh row names", async () => {
		const d = deferredProbe();
		const { gate, refreshes } = harness(d.probe);
		const two = [
			{ kind: 'uncensored' as const, show_key: 'listing:show-uncensored-1' },
			{ kind: 'standard' as const, show_key: 'listing:show-2' }
		];

		gate.request(9);
		// The re-ask replaces the backend's whole row, the versions of
		// the pick among it. A version listed since the page loaded, or
		// one whose audio changed, is offered only once this list
		// replaces the page's.
		d.release(12, false, { versions: two });
		await flush();

		expect(refreshes).toEqual([{ available: true, count: 12, extraEpisodes: [], versions: two }]);
	});

	it('hands back how far the held-back episodes go, with the count', async () => {
		const d = deferredProbe();
		const { gate, refreshes } = harness(d.probe);

		gate.request(10);
		// One source answered eight, and another that held twelve did
		// not answer: nine to twelve exist and cannot be played now,
		// and the strip keeps them drawn.
		d.release(8, false, { heldUpto: 12 });
		await flush();

		expect(refreshes).toEqual([
			{ available: true, count: 8, extraEpisodes: [], versions: [], heldUpto: 12 }
		]);
	});

	it('plays a hole a fresh offer now has past the gap, and hands back what it says', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated, refreshes } = harness(d.probe);

		gate.request(5);
		gate.request(7);
		// One to four play, five is still a hole, and six to ten play
		// past it: seven is there now, five is not.
		const offered = {
			alsoPlayable: [{ from: 6, to: 10 }],
			withheld: [{ from: 5, to: 5 }],
			joined: []
		};
		d.release(4, false, { heldUpto: 5, offered });
		await flush();

		expect(cleared).toEqual([{ episode: 7, count: 4 }]);
		expect(stillGated).toEqual([5]);
		expect(refreshes[0]).toEqual({
			available: true,
			count: 4,
			extraEpisodes: [],
			versions: [],
			heldUpto: 5,
			offered
		});
	});

	it('says it could not check an episode a source that did not answer may hold', async () => {
		const d = deferredProbe();
		const { gate, failed, failedRefreshes, stillGated } = harness(d.probe);

		gate.request(10);
		gate.request(13);
		// Eight play; nine to twelve are held back because the source
		// that had them did not answer. Whether ten is there was not
		// established, and saying "still not in the catalogue" would
		// claim it was. Thirteen is past anything known: still gated.
		d.release(8, false, { heldUpto: 12, unreachable: [{ from: 9, to: 12 }] });
		await flush();

		expect(failed).toEqual([10]);
		expect(failedRefreshes).toEqual([
			{ available: true, count: 8, extraEpisodes: [], versions: [], heldUpto: 12 }
		]);
		expect(stillGated).toEqual([13]);
	});

	it('withholds count and extras from an unconfirmed answer, but keeps the verdict', async () => {
		const d = deferredProbe();
		const { gate, failedRefreshes } = harness(d.probe);

		gate.request(9);
		// Unconfirmed means the per-show fetch failed — and that fetch
		// is what supplies both the exact count and the specials. The
		// count can read high; the empty list is "we could not look",
		// not "there are none", so writing it would delete specials
		// that exist.
		//
		// The verdict survives, because the SEARCH is what produced it
		// and the search answered. A page showing the show as
		// unavailable can recover from that.
		d.release(6, true, { extraEpisodes: [] });
		await flush();

		// The versions are the per-show fetch's too: withheld with the
		// count, since an empty list here is "could not look".
		expect(failedRefreshes).toEqual([
			{ available: true, count: null, extraEpisodes: null, versions: null }
		]);
	});

	it('still answers normally when the strip stayed put', async () => {
		const d = deferredProbe();
		const { gate, cleared, superseded } = harness(d.probe);

		gate.request(5);
		d.release(7);
		await flush();

		expect(cleared).toEqual([{ episode: 5, count: 7 }]);
		expect(superseded).toEqual([]);
	});

	it('asks once for the whole show, however many tiles are clicked', async () => {
		const d = deferredProbe();
		const { gate } = harness(d.probe);

		gate.request(5);
		gate.request(5);
		gate.request(6);
		gate.request(7);

		// "How many episodes do you have?" does not vary by episode.
		// Clicking three different dimmed tiles is the same question
		// three times, and the site is rate-limited, so it goes out
		// once and every waiting tile reads the same answer.
		expect(d.calls).toHaveLength(1);
		expect(gate.isProbing(5)).toBe(true);
		expect(gate.isProbing(6)).toBe(true);
		expect(gate.isProbing(7)).toBe(true);
	});

	it('judges every waiting tile against the single answer', async () => {
		const d = deferredProbe();
		const { gate, cleared, stillGated } = harness(d.probe);

		gate.request(5);
		gate.request(9);
		d.release(6);
		await flush();

		// One answer, two verdicts: 5 is within 6 and plays, 9 is not.
		expect(cleared).toEqual([{ episode: 5, count: 6 }]);
		expect(stillGated).toEqual([9]);
	});

	it('allows a fresh attempt once the previous one settled', async () => {
		const d = deferredProbe();
		const { gate } = harness(d.probe);

		gate.request(5);
		d.release(4);
		await flush();
		expect(gate.isProbing(5)).toBe(false);

		gate.request(5);
		expect(d.calls).toHaveLength(2);
	});

	it('marks only the tiles that were actually clicked as busy', () => {
		const gate = createCapGateProbe({
			probe: () => new Promise<never>(() => {}),
			currentContext: () => 'show-a:sub',
			onCleared: () => {},
			onStillGated: () => {},
			onFailed: () => {},
			onSuperseded: () => {}
		});

		gate.request(5);

		// One lookup covers the show, but the spinner belongs to the
		// tile the user pressed — not to every dimmed tile on screen.
		expect(gate.isProbing(5)).toBe(true);
		expect(gate.isProbing(6)).toBe(false);
	});

	it('releases the in-flight marker even when the probe rejects', async () => {
		const d = deferredProbe();
		const { gate } = harness(d.probe);

		gate.request(5);
		d.fail();
		await flush();

		// A rejection that left the marker set would wedge the tile
		// permanently: every later click would be swallowed as a
		// duplicate.
		expect(gate.isProbing(5)).toBe(false);
	});

	it('asks again for a later click once the first answer landed', async () => {
		const d = deferredProbe();
		const { gate } = harness(d.probe);

		gate.request(5);
		d.release(4);
		await flush();

		gate.request(9);
		// The shared request is only shared while it is in flight; a
		// click after it settled deserves a current answer.
		expect(d.calls).toHaveLength(2);
	});
});

describe('createCapGateProbe — a callback that throws', () => {
	afterEach(() => {
		vi.restoreAllMocks();
	});

	/** The harness's gate, its callbacks swapped for `over`. */
	function gateWith(
		probe: (signal?: AbortSignal) => Promise<CapGateAnswer | null>,
		over: Partial<Parameters<typeof createCapGateProbe>[0]>
	) {
		const superseded: number[] = [];
		const failed: number[] = [];
		const gate = createCapGateProbe({
			probe,
			currentContext: () => 'show-a:sub',
			onCleared: () => {},
			onStillGated: () => {},
			onFailed: (episode) => failed.push(episode),
			onSuperseded: (episode) => superseded.push(episode),
			...over
		});
		return { gate, superseded, failed };
	}

	it('says so, logged once, and leaves no marker behind a click whose context cannot be read, so the next click asks', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		let unreadable = true;
		const { gate, failed, superseded } = gateWith(d.probe, {
			currentContext: () => {
				if (unreadable) throw new Error('context unreadable');
				return 'show-a:sub';
			}
		});

		// Settled here, for every page that asks: the click was just
		// made, so the viewer is there to be told.
		expect(() => gate.request(5)).not.toThrow();
		expect(failed).toEqual([5]);
		expect(superseded).toEqual([]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);

		unreadable = false;
		gate.request(5);
		expect(d.calls).toHaveLength(1);
		expect(gate.isProbing(5)).toBe(true);
	});

	it('ends the run of a lookup that cannot start, and says so', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		let signal: AbortSignal | undefined;
		const { gate, failed } = gateWith((s?: AbortSignal) => {
			signal = s;
			throw new Error('probe threw');
		}, {});

		expect(() => gate.request(5)).not.toThrow();

		expect(signal?.aborted).toBe(true);
		expect(failed).toEqual([5]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('does not join a stopped lookup when the one replacing it could not start', () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		let context = 'show-a:sub';
		let throws = false;
		const signals: (AbortSignal | undefined)[] = [];
		const { gate } = gateWith(
			(signal?: AbortSignal) => {
				signals.push(signal);
				if (throws) throw new Error('probe threw');
				return new Promise<never>(() => {});
			},
			{ currentContext: () => context }
		);

		gate.request(5);
		// Another audio: the first lookup is stopped, and its
		// replacement cannot start.
		context = 'show-a:dub';
		throws = true;
		gate.request(6);
		expect(signals[0]?.aborted).toBe(true);

		// Back on the first audio, a click asks afresh rather than
		// joining the lookup that was stopped, which would only say
		// it failed.
		context = 'show-a:sub';
		throws = false;
		gate.request(7);
		expect(signals).toHaveLength(3);
	});

	it('tells the viewer once when the failure callback throws on an unconfirmed answer', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		const failed: (CapGateRefresh | null)[] = [];
		const { gate, superseded } = gateWith(d.probe, {
			onFailed: (_episode, refresh) => {
				failed.push(refresh);
				throw new Error('onFailed threw');
			}
		});

		gate.request(5);
		// Unconfirmed: the failure callback is handed what the search
		// established.
		d.release(9, true);
		await flush();

		// Not asked again with nothing: it was already asked, and the
		// viewer may already have been told.
		expect(failed).toHaveLength(1);
		expect(failed[0]).not.toBeNull();
		expect(superseded).toEqual([5]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('tells the viewer when the still-gated callback throws, logged once', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		const { gate, failed, superseded } = gateWith(d.probe, {
			onStillGated: () => {
				throw new Error('onStillGated threw');
			}
		});

		gate.request(5);
		d.release(4);
		await flush();

		expect(failed).toEqual([5]);
		expect(superseded).toEqual([]);
		expect(error).toHaveBeenCalledTimes(1);
	});

	it('lets the page go, logged once, when the failure callback throws', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		const { gate, superseded } = gateWith(d.probe, {
			onFailed: () => {
				throw new Error('onFailed threw');
			}
		});

		gate.request(5);
		d.fail();
		await flush();

		expect(superseded).toEqual([5]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('lets the page go when the context cannot be read as the answer lands', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		let reads = 0;
		const { gate, superseded, failed } = gateWith(d.probe, {
			currentContext: () => {
				reads += 1;
				if (reads > 1) throw new Error('context unreadable');
				return 'show-a:sub';
			}
		});

		gate.request(5);
		d.release(9);
		await flush();

		// Nothing can be said about a page whose context is unknown: the
		// viewer may have left it.
		expect(failed).toEqual([]);
		expect(superseded).toEqual([5]);
		expect(error).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('logs a release that throws too, on the same line', async () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deferredProbe();
		const { gate } = gateWith(d.probe, {
			onFailed: () => {
				throw new Error('onFailed threw');
			},
			onSuperseded: () => {
				throw new Error('onSuperseded threw');
			}
		});

		gate.request(5);
		d.fail();
		await flush();

		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0]).toHaveLength(3);
		expect(gate.isProbing(5)).toBe(false);
	});
});

describe('capGateAnswerFrom', () => {
	it('reads a settled answer whole, the extras defaulting to none', () => {
		expect(
			capGateAnswerFrom({
				available: true,
				episode_count: 7,
				extra_episodes: ['7.5'],
				episode_count_approximate: false,
				provider: 'source-a'
			})
		).toEqual({
			count: 7,
			approximate: false,
			available: true,
			extraEpisodes: ['7.5'],
			versions: []
		});
		expect(
			capGateAnswerFrom({
				available: true,
				episode_count: 4,
				extra_episodes: [],
				episode_count_approximate: true,
				provider: 'source-a'
			})
		).toEqual({ count: 4, approximate: true, available: true, extraEpisodes: [], versions: [] });
	});

	it("reads the show's versions, none when the answer names none", () => {
		const two = [
			{ kind: 'uncensored' as const, show_key: 'listing:show-uncensored-1' },
			{ kind: 'standard' as const, show_key: 'listing:show-2' }
		];
		expect(
			capGateAnswerFrom({
				available: true,
				episode_count: 7,
				extra_episodes: [],
				episode_count_approximate: false,
				provider: 'source-a',
				versions: two
			})?.versions
		).toEqual(two);
	});

	it('reads how far the held-back episodes go, when the answer says', () => {
		const read = {
			available: true,
			episode_count: 8,
			extra_episodes: [],
			episode_count_approximate: false,
			provider: null
		};
		expect(capGateAnswerFrom({ ...read, heldUpto: 12 })?.heldUpto).toBe(12);
		expect(capGateAnswerFrom({ ...read, unreachable: [{ from: 9, to: 12 }] })?.unreachable).toEqual(
			[{ from: 9, to: 12 }]
		);
		expect(capGateAnswerFrom(read)).not.toHaveProperty('unreachable');
		expect(capGateAnswerFrom({ ...read, heldUpto: null })?.heldUpto).toBeNull();
		expect(capGateAnswerFrom(read)).not.toHaveProperty('heldUpto');
	});

	it('reads an unsettled answer as no answer at all', () => {
		// The probe reached the provider and came back without a
		// verdict. Its `available: false` means nothing, and the
		// controller's word for "nothing was established" is null —
		// the same path the request's failure took before this answer
		// existed, so the tile reports it could not tell rather than
		// that the show is gone.
		expect(
			capGateAnswerFrom({
				available: false,
				episode_count: null,
				extra_episodes: [],
				episode_count_approximate: false,
				provider: null,
				unsettled: 'unanswered'
			})
		).toBeNull();
	});

	it('reads a refusal by name as the show being unavailable', () => {
		// The catalogue lists nothing named for the show: the tile is
		// gated as for a show the provider does not carry, with no count
		// and no extras — not the could-not-tell of an unsettled answer.
		expect(
			capGateAnswerFrom({
				available: false,
				episode_count: null,
				extra_episodes: [],
				episode_count_approximate: false,
				provider: null,
				unsettled: 'refused'
			})
		).toEqual({
			count: null,
			approximate: false,
			available: false,
			extraEpisodes: [],
			versions: [],
			refused: true
		});
	});
});

describe('createCapGateProbe — a recheck that never answers', () => {
	it('stops its probe past the bound and says it failed, and the next click asks afresh', async () => {
		vi.useFakeTimers();
		try {
			const calls: (AbortSignal | undefined)[] = [];
			const probe = (s?: AbortSignal) => {
				calls.push(s);
				return new Promise<CapGateAnswer | null>((_res, rej) =>
					s?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
				);
			};
			const { gate, failed, failedRefreshes } = harness(probe);
			gate.request(5);
			await vi.advanceTimersByTimeAsync(CHECK_BOUND_MS - 1000);
			// Joins the one out: it is given up with it.
			gate.request(6);
			await vi.advanceTimersByTimeAsync(999);
			expect(failed).toEqual([]);
			expect(calls[0]?.aborted).toBe(false);
			await vi.advanceTimersByTimeAsync(1);
			expect(failed).toEqual([5, 6]);
			expect(failedRefreshes).toEqual([null, null]);
			expect(calls).toHaveLength(1);
			expect(calls[0]?.aborted).toBe(true);
			expect(gate.isProbing(5)).toBe(false);
			gate.request(5);
			expect(calls).toHaveLength(2);
			expect(calls[1]?.aborted).toBe(false);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('createCapGateProbe — a superseded recheck', () => {
	it("stops its probe when the page's context moves on, and lets the page go", async () => {
		// A recheck asked under sub, then the page moves to dub (or to
		// another show on the same route): its answer is discarded on
		// arrival, so its probe must not go on holding a limiter slot
		// until the provider answers.
		let signal: AbortSignal | undefined;
		const probe = (s?: AbortSignal) => {
			signal = s;
			return new Promise<CapGateAnswer | null>((_res, rej) =>
				s?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
			);
		};
		const { gate, superseded, failed, showing } = harness(probe);
		gate.request(5);
		expect(signal).toBeInstanceOf(AbortSignal);
		showing.mode = 'dub';
		gate.supersede();
		expect(signal?.aborted).toBe(true);
		await flush();
		expect(superseded).toEqual([5]);
		expect(failed).toEqual([]);
	});

	it('a click right after a supersede asks afresh instead of joining the stopped lookup', async () => {
		const calls: (AbortSignal | undefined)[] = [];
		const probe = (s?: AbortSignal) => {
			calls.push(s);
			return new Promise<CapGateAnswer | null>((_res, rej) =>
				s?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
			);
		};
		const { gate, failed, showing } = harness(probe);
		gate.request(5);
		showing.mode = 'dub';
		gate.supersede();
		gate.request(6);
		expect(calls).toHaveLength(2);
		expect(calls[1]?.aborted).toBe(false);
		await flush();
		expect(failed).toEqual([]);
	});

	it('a click in a context the lookup was not asked in stops that lookup as it asks afresh', async () => {
		// The context can move on without a supersede — the page names
		// a navigation it started in its context, which no supersede
		// follows. The click asks afresh, and the lookup it replaces is
		// stopped: its answer is about a context the page has left, and
		// nothing could stop it later.
		const calls: (AbortSignal | undefined)[] = [];
		const probe = (s?: AbortSignal) => {
			calls.push(s);
			return new Promise<CapGateAnswer | null>((_res, rej) =>
				s?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')))
			);
		};
		const { gate, failed, superseded, showing } = harness(probe);
		gate.request(5);
		showing.mode = 'dub';
		gate.request(6);
		expect(calls).toHaveLength(2);
		expect(calls[0]?.aborted).toBe(true);
		expect(calls[1]?.aborted).toBe(false);
		await flush();
		expect(superseded).toEqual([5]);
		expect(failed).toEqual([]);
		// The lookup that replaced it is still the one a supersede stops.
		gate.supersede();
		expect(calls[1]?.aborted).toBe(true);
	});
});

// The show page starts a recheck from a tile's click and holds no
// promise of it: the page raises its overlay first and counts on one
// of the outcomes to let it go. A throw anywhere in the recheck — the
// lookup failing to start, the context unreadable, an outcome that
// throws — must still let the page go, be logged once, and escape
// nowhere.
describe('createCapGateProbe — a throw nobody can catch', () => {
	const boom = new Error('boom');
	afterEach(() => vi.restoreAllMocks());

	/** A recheck whose deps a case breaks; what each outcome was told. */
	function broken(over: Partial<CapGateProbeDeps> = {}) {
		const told: string[] = [];
		const probes: number[] = [];
		const answer: CapGateAnswer = {
			count: 7,
			approximate: false,
			available: true,
			extraEpisodes: [],
			versions: []
		};
		const gate = createCapGateProbe({
			probe: async () => {
				probes.push(probes.length + 1);
				return answer;
			},
			currentContext: () => 'show-a:sub',
			onCleared: (episode) => told.push(`cleared:${episode}`),
			onStillGated: (episode) => told.push(`still:${episode}`),
			onFailed: (episode) => told.push(`failed:${episode}`),
			onSuperseded: (episode) => told.push(`superseded:${episode}`),
			...over
		});
		return { gate, told, probes };
	}

	/** Runs `act`, failing on any rejection nobody handled meanwhile. */
	async function nothingEscapes(act: () => void | Promise<void>) {
		const escaped: unknown[] = [];
		const note = (e: unknown) => escaped.push(e);
		process.on('unhandledRejection', note);
		try {
			await act();
			await flush();
			await flush();
		} finally {
			process.off('unhandledRejection', note);
		}
		expect(escaped).toEqual([]);
	}

	it('lets the page go, saying the recheck failed, when the lookup throws as it starts', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let starts = 0;
		const { gate, told } = broken({
			probe: () => {
				starts += 1;
				if (starts === 1) throw boom;
				return Promise.resolve(null);
			}
		});
		await nothingEscapes(() => expect(() => gate.request(5)).not.toThrow());
		expect(told).toEqual(['failed:5']);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(boom);
		// The tile is free: a later click asks again.
		expect(gate.isProbing(5)).toBe(false);
		gate.request(5);
		await flush();
		expect(starts).toBe(2);
	});

	it('lets the page go, saying the recheck failed, when the context cannot be read at the click', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { gate, told } = broken({
			currentContext: () => {
				throw boom;
			}
		});
		await nothingEscapes(() => expect(() => gate.request(5)).not.toThrow());
		expect(told).toEqual(['failed:5']);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	for (const outcome of ['onCleared', 'onStillGated'] as const) {
		it(`says the recheck failed when ${outcome} throws, logged once`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const { gate, told } = broken({
				[outcome]: () => {
					throw boom;
				},
				probe: async () => ({
					count: outcome === 'onCleared' ? 7 : 3,
					approximate: false,
					available: true,
					extraEpisodes: [],
					versions: []
				})
			});
			await nothingEscapes(() => gate.request(5));
			expect(told).toEqual(['failed:5']);
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		});
	}

	it('lets the page go without a word when saying the recheck failed throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const failed: number[] = [];
		const { gate, told } = broken({
			probe: async () => null,
			onFailed: (episode) => {
				failed.push(episode);
				throw boom;
			}
		});
		await nothingEscapes(() => gate.request(5));
		// Said once: a notice that threw is not said again.
		expect(failed).toEqual([5]);
		expect(told).toEqual(['superseded:5']);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('logs a let-go that throws once, and nothing escapes', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let context = 'show-a:sub';
		const { gate, told } = broken({
			probe: async () => {
				context = 'show-b:sub';
				return null;
			},
			currentContext: () => context,
			onSuperseded: () => {
				throw boom;
			}
		});
		await nothingEscapes(() => gate.request(5));
		// The viewer left: nothing is said about the show behind them.
		expect(told).toEqual([]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(gate.isProbing(5)).toBe(false);
	});

	it('lets the page go without a word when the context cannot be read as the answer lands', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let reads = 0;
		const { gate, told } = broken({
			currentContext: () => {
				reads += 1;
				if (reads > 1) throw boom;
				return 'show-a:sub';
			}
		});
		await nothingEscapes(() => gate.request(5));
		expect(told).toEqual(['superseded:5']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('asks afresh after a lookup that threw as it started replaced one', async () => {
		// The lookup it was to replace was stopped: a click back in that
		// lookup's context must not join it.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let context = 'show-a:sub';
		const signals: AbortSignal[] = [];
		const { gate, told } = broken({
			currentContext: () => context,
			probe: (signal) => {
				if (context === 'show-b:sub') throw boom;
				signals.push(signal!);
				return new Promise<CapGateAnswer | null>(() => {});
			}
		});
		gate.request(5);
		context = 'show-b:sub';
		gate.request(6);
		context = 'show-a:sub';
		gate.request(7);
		await flush();
		expect(signals).toHaveLength(2);
		expect(signals[0].aborted).toBe(true);
		expect(signals[1].aborted).toBe(false);
		expect(told).toEqual(['failed:6']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('lets the page go without a word when the context cannot be read as a failed lookup lands', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let reads = 0;
		const { gate, told } = broken({
			probe: async () => {
				throw new Error('probe failed');
			},
			currentContext: () => {
				reads += 1;
				if (reads > 1) throw boom;
				return 'show-a:sub';
			}
		});
		await nothingEscapes(() => gate.request(5));
		expect(told).toEqual(['superseded:5']);
		expect(logged).toHaveBeenCalledTimes(1);
	});
});
