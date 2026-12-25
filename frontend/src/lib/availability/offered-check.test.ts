import { describe, expect, it, vi } from 'vitest';

import { VERSION_KINDS, type AvailabilityArgs, type AvailabilityResponse } from '$lib/api';
import { RefillWaiter, type RefillEnded, type Served } from '$lib/refill/refill';
import { checkOffered, type OfferedCheckDeps } from './offered-check';
import type { PageAvailability, ShowOffer } from './offer';

const ARGS: AvailabilityArgs = { title: 'A Show', mode: 'sub', kitsu_id: '7' };

const offer = (count: number, pending: boolean): ShowOffer => ({
	available: true,
	episode_count: count,
	extra_episodes: [],
	known_upto: 12,
	also_playable: [],
	withheld: [],
	pending,
	revision: `r${count}`
});

const read = (count: number): AvailabilityResponse => ({
	available: true,
	episode_count: count,
	extra_episodes: [],
	episode_count_approximate: false,
	provider: null
});

/** An offer as the pages read it: the released answer's fields, and
 *  no episode held back by the offers here, which withhold none and
 *  say nothing past their count. */
const readOffer = (count: number): PageAvailability => ({
	...read(count),
	heldUpto: null,
	unreachable: [],
	offered: { alsoPlayable: [], withheld: [], joined: [] }
});

type Answer = Served<AvailabilityResponse | ShowOffer>;

/** A backend answering the reads in `answers`, in order, whose wait
 *  says ticket 7 ended `landed` once `land` is called. */
function harness(answers: Answer[], landed = true) {
	const sent: AvailabilityArgs[] = [];
	const released: number[][] = [];
	let land!: () => void;
	const lands = new Promise<void>((r) => (land = r));
	const wait = vi.fn(async (tickets: number[]): Promise<RefillEnded[]> => {
		await lands;
		return tickets.map((ticket) => ({ ticket, landed }));
	});
	const deps: OfferedCheckDeps = {
		post: async (args) => {
			sent.push(args);
			const next = answers.shift();
			if (!next) throw new Error('an unexpected read');
			return next;
		},
		waiter: new RefillWaiter(wait, undefined, (tickets) => released.push(tickets)),
		kinds: VERSION_KINDS
	};
	return { deps, sent, released, wait, land };
}

const settled = () => new Promise((r) => setTimeout(r, 0));

describe('checkOffered', () => {
	it('hands back a released answer, and waits on nothing', async () => {
		const answer: AvailabilityResponse = { ...read(4), provider: 'source-a' };
		const h = harness([{ data: answer, refills: [] }]);
		const onRefill = vi.fn();
		const signal = new AbortController().signal;
		expect(await checkOffered(ARGS, { signal, onRefill }, h.deps)).toBe(answer);
		await settled();
		expect(h.sent).toEqual([ARGS]);
		expect(h.wait).not.toHaveBeenCalled();
		expect(h.released).toEqual([]);
		expect(onRefill).not.toHaveBeenCalled();
	});

	it('reads once more when the reading behind an offer lands', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(12, false), refills: [] }
		]);
		const onRefill = vi.fn();
		const signal = new AbortController().signal;
		const asked = { ...ARGS, bypass_cache: true };
		expect(await checkOffered(asked, { signal, onRefill }, h.deps)).toEqual(readOffer(8));
		await settled();
		expect(h.sent).toEqual([asked]);
		expect(onRefill).not.toHaveBeenCalled();

		h.land();
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalledWith(readOffer(12)));
		// What the reading kept answers the second read: asking past it
		// would start the reading over.
		expect(h.sent).toEqual([asked, ARGS]);
		expect(onRefill).toHaveBeenCalledTimes(1);
	});

	it('says the read once more is over once it has been handed on', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(12, false), refills: [] }
		]);
		const log: string[] = [];
		await checkOffered(
			ARGS,
			{
				signal: new AbortController().signal,
				onRefill: () => log.push('again'),
				onRefillEnd: () => log.push('over')
			},
			h.deps
		);
		await settled();
		expect(log).toEqual([]);
		h.land();
		await vi.waitFor(() => expect(log).toEqual(['again', 'over']));
	});

	it('says the read once more is over when none follows, or the reading did not land', async () => {
		const none = harness([{ data: offer(8, false), refills: [] }]);
		const told: string[] = [];
		await checkOffered(
			ARGS,
			{
				signal: new AbortController().signal,
				onRefill: () => {},
				onRefillEnd: () => told.push('none')
			},
			none.deps
		);
		const lost = harness([{ data: offer(8, true), refills: [7] }], false);
		await checkOffered(
			ARGS,
			{
				signal: new AbortController().signal,
				onRefill: () => {},
				onRefillEnd: () => told.push('lost')
			},
			lost.deps
		);
		lost.land();
		await vi.waitFor(() => expect(told.sort()).toEqual(['lost', 'none']));
	});

	it('says the read once more is over at once when nobody asked to hear of a landing', async () => {
		const h = harness([{ data: offer(8, true), refills: [7] }]);
		const over = vi.fn();
		await checkOffered(ARGS, { signal: new AbortController().signal, onRefillEnd: over }, h.deps);
		expect(over).toHaveBeenCalledTimes(1);
		expect(h.released).toEqual([[7]]);
		expect(h.wait).not.toHaveBeenCalled();
	});

	it('says the read once more is over when it lands and the read fails', async () => {
		const h = harness([{ data: offer(8, true), refills: [7] }]);
		const onRefill = vi.fn();
		const over = vi.fn();
		await checkOffered(
			ARGS,
			{ signal: new AbortController().signal, onRefill, onRefillEnd: over },
			h.deps
		);
		// The read once more finds no answer: the harness has none left.
		h.land();
		await vi.waitFor(() => expect(over).toHaveBeenCalledTimes(1));
		// It was asked, and failed.
		expect(h.sent).toHaveLength(2);
		expect(onRefill).not.toHaveBeenCalled();
	});

	it('says the read once more is over for a page that left before the reading landed', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(12, false), refills: [] }
		]);
		const onRefill = vi.fn();
		const over = vi.fn();
		const page = new AbortController();
		await checkOffered(ARGS, { signal: page.signal, onRefill, onRefillEnd: over }, h.deps);
		await vi.waitFor(() => expect(h.wait).toHaveBeenCalled());
		page.abort();
		h.land();
		await vi.waitFor(() => expect(over).toHaveBeenCalledTimes(1));
		expect(onRefill).not.toHaveBeenCalled();
	});

	it('says the read once more is over, and lets nothing escape, when handing it on throws, said once', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(12, false), refills: [] }
		]);
		const escaped: unknown[] = [];
		const onEscape = (reason: unknown) => escaped.push(reason);
		process.on('unhandledRejection', onEscape);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			const over = vi.fn();
			await checkOffered(
				ARGS,
				{
					signal: new AbortController().signal,
					onRefill: () => {
						throw new Error('the page could not take it');
					},
					onRefillEnd: over
				},
				h.deps
			);
			h.land();
			await vi.waitFor(() => expect(over).toHaveBeenCalledTimes(1));
			await new Promise((r) => setTimeout(r, 20));
			expect(escaped).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
			process.off('unhandledRejection', onEscape);
		}
	});

	it('lets nothing escape when being told the read once more is over throws, said once each time', async () => {
		const ending = () => {
			throw new Error('the page is gone');
		};
		const escaped: unknown[] = [];
		const onEscape = (reason: unknown) => escaped.push(reason);
		process.on('unhandledRejection', onEscape);
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			// After a read once more.
			const h = harness([
				{ data: offer(8, true), refills: [7] },
				{ data: offer(12, false), refills: [] }
			]);
			const told = vi.fn();
			await checkOffered(
				ARGS,
				{ signal: new AbortController().signal, onRefill: told, onRefillEnd: ending },
				h.deps
			);
			h.land();
			await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
			await new Promise((r) => setTimeout(r, 20));
			expect(logged).toHaveBeenCalledTimes(1);
			// With nothing to read once more: the answer still comes back.
			const plain = harness([{ data: offer(4, false), refills: [] }]);
			await expect(
				checkOffered(
					ARGS,
					{ signal: new AbortController().signal, onRefillEnd: ending },
					plain.deps
				)
			).resolves.toMatchObject({ episode_count: 4 });
			expect(logged).toHaveBeenCalledTimes(2);
			expect(escaped).toEqual([]);
		} finally {
			logged.mockRestore();
			process.off('unhandledRejection', onEscape);
		}
	});

	it('does not read again when the reading ended without landing', async () => {
		const h = harness([{ data: offer(8, true), refills: [7] }], false);
		const onRefill = vi.fn();
		await checkOffered(ARGS, { signal: new AbortController().signal, onRefill }, h.deps);
		h.land();
		await vi.waitFor(() => expect(h.wait).toHaveBeenCalled());
		await settled();
		expect(h.sent).toHaveLength(1);
		expect(onRefill).not.toHaveBeenCalled();
	});

	it('lets the ticket go when nobody asked to hear of the landing', async () => {
		const h = harness([{ data: offer(8, true), refills: [7] }]);
		expect(await checkOffered(ARGS, { signal: new AbortController().signal }, h.deps)).toEqual(
			readOffer(8)
		);
		await settled();
		expect(h.released).toEqual([[7]]);
		expect(h.wait).not.toHaveBeenCalled();
		expect(h.sent).toHaveLength(1);
	});

	it('says nothing to a page that left before the reading landed', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(12, false), refills: [] }
		]);
		const onRefill = vi.fn();
		const page = new AbortController();
		await checkOffered(ARGS, { signal: page.signal, onRefill }, h.deps);
		await vi.waitFor(() => expect(h.wait).toHaveBeenCalled());
		page.abort();
		h.land();
		await settled();
		expect(h.released).toEqual([[7]]);
		expect(h.sent).toHaveLength(1);
		expect(onRefill).not.toHaveBeenCalled();
	});

	it('lets go of a ticket the second read carries, and reads no third time', async () => {
		const h = harness([
			{ data: offer(8, true), refills: [7] },
			{ data: offer(9, true), refills: [8] }
		]);
		const onRefill = vi.fn();
		await checkOffered(ARGS, { signal: new AbortController().signal, onRefill }, h.deps);
		h.land();
		await vi.waitFor(() => expect(onRefill).toHaveBeenCalledWith(readOffer(9)));
		await settled();
		expect(h.released).toEqual([[8]]);
		expect(h.sent).toHaveLength(2);
	});
});
