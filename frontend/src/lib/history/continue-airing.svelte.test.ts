import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';

import type { AiringStatus } from '$lib/api';
import { datedAired } from '$lib/detail/aired-evidence';
import { pageByNumber } from '$lib/detail/listed-reach';
import type { FloorPages } from './airing-answers';
import { createContinueAiring, type ContinueAiringDeps } from './continue-airing.svelte';

// Home's copy of what the show page knows about an airing show: the
// schedule, read once per show, with the anime database's own dated
// episodes as a floor under its aired count.

const FIVE_OUT: AiringStatus = { aired: 5, next_episode: 6, next_airing_at: null, upcoming: [] };
const NOW = Date.parse('2026-12-17T12:00:00Z');

function defer<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function book(read: ContinueAiringDeps['read'], extra: Partial<ContinueAiringDeps> = {}) {
	const changed: string[] = [];
	// Each case starts with nothing remembered, and with a hold that
	// runs out only when the case runs its timer.
	const timers: (() => void)[] = [];
	const airing = createContinueAiring({
		read,
		onChange: (id) => changed.push(id),
		now: () => NOW,
		memory: new Map(),
		floorMemory: new Map(),
		pageMemory: new Map(),
		visitMemory: new Map(),
		schedule: (fn) => void timers.push(fn),
		...extra
	});
	return { airing, changed, timers };
}

const current = (id: string) => ({ id, status: 'current' });
const dated = (number: number, airdate: string | null) => ({
	number,
	relative_number: number,
	airdate
});

describe('createContinueAiring', () => {
	it("reads an airing show's schedule and says when it landed", async () => {
		const read = vi.fn(() => Promise.resolve(FIVE_OUT));
		const { airing, changed } = book(read);
		expect(airing.airing('k1')).toBeNull();
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		expect(airing.airing('k1')).toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledWith('k1', expect.anything());
	});

	it('reads each show once, however many rows want it', async () => {
		const read = vi.fn(() => Promise.resolve(FIVE_OUT));
		const { airing, changed } = book(read);
		airing.want(current('k1'));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.want(current('k1'));
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('reads nothing for a finished show or one with no status, as the show page does', async () => {
		const read = vi.fn(() => Promise.resolve(FIVE_OUT));
		const { airing } = book(read);
		airing.want({ id: 'k1', status: 'finished' });
		airing.want({ id: 'k2', status: null });
		expect(read).not.toHaveBeenCalled();
		expect((await airing.settled({ id: 'k1', status: 'finished' }))()).toBeNull();
		expect(airing.airing('k1')).toBeNull();
	});

	it('answers a click on a match that asks for no schedule with what the card reads', async () => {
		// One show, two matches of it: a fresh one still airing, whose
		// schedule landed, and a stale one already marked finished. The
		// card reads the show's answer whichever match it has, and so
		// does the click.
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		const read = await airing.settled({ id: 'k1', status: 'finished' });
		expect(read()).toEqual(airing.airing('k1'));
		expect(read()).toEqual(FIVE_OUT);
	});

	it('waits, for a match that asks for no schedule, on the read a sibling match started', async () => {
		// The card is held while that read is out, whichever match it
		// holds: the click waits for it as a current match's click does.
		const schedule = defer<AiringStatus>();
		const { airing } = book(() => schedule.promise);
		airing.want(current('k1'));
		let landed = false;
		const settled = airing.settled({ id: 'k1', status: 'finished' }).then((read) => {
			landed = true;
			return read;
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(landed).toBe(false);
		schedule.resolve(FIVE_OUT);
		expect((await settled)()).toEqual(FIVE_OUT);
	});

	it('leaves a show whose schedule could not be read unknown, which gates nothing', async () => {
		// Its cards stop waiting: the change is the hold ending.
		const { airing, changed } = book(() => Promise.reject(new Error('down')));
		airing.want(current('k1'));
		expect((await airing.settled(current('k1')))()).toBeNull();
		expect(airing.airing('k1')).toBeNull();
		expect(airing.held(current('k1'))).toBe(false);
		expect(changed).toEqual(['k1']);
	});

	it('raises the aired count to the episodes the anime database dates as out', async () => {
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(6, '2026-12-10'), dated(7, '2026-12-16'), dated(8, '2026-12-24')]);
		expect(airing.airing('k1')?.aired).toBe(7);
		expect(changed).toEqual(['k1', 'k1']);
	});

	it('says nothing for a page that proves no more than the schedule', async () => {
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(4, '2026-11-01'), dated(5, '2026-11-08'), dated(6, null)]);
		expect(airing.airing('k1')).toEqual(FIVE_OUT);
		expect(changed).toEqual(['k1']);
	});

	it('keeps a page read before the schedule, and applies it when the schedule lands', async () => {
		const schedule = defer<AiringStatus>();
		const { airing, changed } = book(() => schedule.promise);
		airing.want(current('k1'));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		expect(airing.airing('k1')).toBeNull();
		schedule.resolve(FIVE_OUT);
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it('keeps the highest floor of every page read', async () => {
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		airing.notePage('k1', [dated(1, '2026-10-01')]);
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it('lets a click wait for a schedule still out, sharing its read', async () => {
		const schedule = defer<AiringStatus>();
		const read = vi.fn(() => schedule.promise);
		const { airing } = book(read);
		airing.want(current('k1'));
		const waited = airing.settled(current('k1'));
		schedule.resolve(FIVE_OUT);
		expect((await waited)()).toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('lets a click read a show no row asked about yet', async () => {
		const read = vi.fn(() => Promise.resolve(FIVE_OUT));
		const { airing } = book(read);
		expect((await airing.settled(current('k1')))()).toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("answers a click with the floor the card's pages proved", async () => {
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		expect((await airing.settled(current('k1')))()).toMatchObject({ aired: 7 });
	});

	it("lets a click's reader read a floor a page raised after the schedule landed", async () => {
		// The click reads when it decides, after its own lookup: a page
		// that landed meanwhile moved the card, and the click follows it.
		const { airing } = book(() => Promise.resolve(FIVE_OUT));
		const read = await airing.settled(current('k1'));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		expect(read()?.aired).toBe(7);
	});

	it('dates pages by the clock when given none', async () => {
		const changed: string[] = [];
		const airing = createContinueAiring({
			read: () => Promise.resolve(FIVE_OUT),
			onChange: (id) => changed.push(id),
			memory: new Map()
		});
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(7, '2020-10-01')]);
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it("reads under the page's signal, so leaving Home cancels a read still out", () => {
		const page = new AbortController();
		const read = vi.fn<ContinueAiringDeps['read']>(() => new Promise<AiringStatus>(() => {}));
		const { airing } = book(read, { signal: page.signal });
		airing.want(current('k1'));
		expect(read).toHaveBeenCalledWith('k1', { signal: page.signal });
	});
});

describe('a card waiting for its show', () => {
	// The show page holds its Continue while the schedule is out; Home
	// holds the card, briefly, so it does not offer one episode and then
	// another.

	it('waits while the schedule of a show still airing is out', async () => {
		const schedule = defer<AiringStatus>();
		const { airing, changed } = book(() => schedule.promise);
		airing.want(current('k1'));
		expect(airing.held(current('k1'))).toBe(true);
		schedule.resolve(FIVE_OUT);
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		expect(airing.held(current('k1'))).toBe(false);
	});

	it('is drawn without an answer once the hold runs out, and moves when one lands', async () => {
		const schedule = defer<AiringStatus>();
		const { airing, changed, timers } = book(() => schedule.promise);
		airing.want(current('k1'));
		expect(timers).toHaveLength(1);
		timers[0]();
		expect(airing.held(current('k1'))).toBe(false);
		expect(airing.airing('k1')).toBeNull();
		expect(changed).toEqual(['k1']);
		schedule.resolve(FIVE_OUT);
		await vi.waitFor(() => expect(changed).toEqual(['k1', 'k1']));
		expect(airing.airing('k1')).toEqual(FIVE_OUT);
	});

	it('says nothing when the hold runs out after the answer', async () => {
		const { airing, changed, timers } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		timers[0]();
		expect(changed).toEqual(['k1']);
	});

	it('never waits for a finished show, one with no status, or one never asked about', () => {
		const { airing, timers } = book(() => new Promise<AiringStatus>(() => {}));
		airing.want({ id: 'k1', status: 'finished' });
		airing.want({ id: 'k2', status: null });
		expect(airing.held({ id: 'k1', status: 'finished' })).toBe(false);
		expect(airing.held({ id: 'k2', status: null })).toBe(false);
		expect(airing.held(current('k3'))).toBe(false);
		expect(timers).toHaveLength(0);
	});

	it('holds for the card wait unless told otherwise', () => {
		const asked: number[] = [];
		const { airing } = book(() => new Promise<AiringStatus>(() => {}), {
			schedule: (_fn, ms) => void asked.push(ms)
		});
		airing.want(current('k1'));
		expect(asked).toEqual([1000]);
	});
});

describe('what an earlier visit learned', () => {
	it('starts a visit from it, without waiting, and reads again', async () => {
		const memory = new Map([['k1', FIVE_OUT]]);
		const read = vi.fn(() => new Promise<AiringStatus>(() => {}));
		const { airing, timers } = book(read, { memory });
		airing.want(current('k1'));
		expect(airing.held(current('k1'))).toBe(false);
		expect(airing.airing('k1')).toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledTimes(1);
		expect(timers).toHaveLength(0);
	});

	it('says nothing when the read answers as remembered', async () => {
		const memory = new Map([['k1', FIVE_OUT]]);
		const { airing, changed } = book(() => Promise.resolve({ ...FIVE_OUT }), { memory });
		airing.want(current('k1'));
		await airing.settled(current('k1'));
		expect(changed).toEqual([]);
	});

	it('moves the cards when the read answers otherwise, and remembers that', async () => {
		const memory = new Map([['k1', FIVE_OUT]]);
		const six = { ...FIVE_OUT, aired: 6, next_episode: 7 };
		const { airing, changed } = book(() => Promise.resolve(six), { memory });
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		expect(airing.airing('k1')?.aired).toBe(6);
		expect(memory.get('k1')).toEqual(six);
	});

	it('keeps what it remembered when the read fails', async () => {
		const memory = new Map([['k1', FIVE_OUT]]);
		const { airing, changed } = book(() => Promise.reject(new Error('down')), { memory });
		airing.want(current('k1'));
		await airing.settled(current('k1'));
		expect(airing.airing('k1')).toEqual(FIVE_OUT);
		expect(memory.get('k1')).toEqual(FIVE_OUT);
		expect(changed).toEqual([]);
	});

	it('remembers what a visit read, for the next', async () => {
		const memory = new Map<string, AiringStatus>();
		const { airing } = book(() => Promise.resolve(FIVE_OUT), { memory });
		airing.want(current('k1'));
		await airing.settled(current('k1'));
		expect(memory.get('k1')).toEqual(FIVE_OUT);
	});

	it("is the session's when none is given, shared between visits", async () => {
		const first = createContinueAiring({
			read: () => Promise.resolve(FIVE_OUT),
			onChange: () => {},
			schedule: () => {},
			now: () => NOW
		});
		await first.settled(current('k-session'));
		first.notePage('k-session', [dated(7, '2026-12-16')]);
		const second = createContinueAiring({
			read: () => new Promise<AiringStatus>(() => {}),
			onChange: () => {},
			schedule: () => {}
		});
		second.want(current('k-session'));
		expect(second.airing('k-session')?.aired).toBe(7);
	});
});

describe('once Home is left', () => {
	it('tells the page nothing more', async () => {
		const leave = new AbortController();
		const schedule = defer<AiringStatus>();
		const { airing, changed, timers } = book(() => schedule.promise, { signal: leave.signal });
		airing.want(current('k1'));
		leave.abort();
		timers[0]();
		schedule.resolve(FIVE_OUT);
		await airing.settled(current('k1'));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		expect(changed).toEqual([]);
	});
});

describe('the floor an earlier visit proved', () => {
	it('starts a visit from it: dated episodes do not un-air', () => {
		const { airing } = book(() => new Promise<AiringStatus>(() => {}), {
			memory: new Map([['k1', FIVE_OUT]]),
			floorMemory: new Map([['k1', 7]])
		});
		airing.want(current('k1'));
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it('remembers what a visit proved, for the next', () => {
		const floorMemory = new Map<string, number>();
		const { airing } = book(() => new Promise<AiringStatus>(() => {}), { floorMemory });
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		expect(floorMemory.get('k1')).toBe(7);
	});
});

describe('a remembered answer past its next airing', () => {
	// An episode may have aired since: the answer is not drawn, and the
	// cards wait for the new one as for a first.
	const due = (at: number): AiringStatus => ({ ...FIVE_OUT, next_airing_at: at });

	it('is not drawn, and the cards wait', () => {
		const { airing } = book(() => new Promise<AiringStatus>(() => {}), {
			memory: new Map([['k1', due(NOW / 1000 - 60)]])
		});
		airing.want(current('k1'));
		expect(airing.held(current('k1'))).toBe(true);
		expect(airing.airing('k1')).toBeNull();
	});

	it('does not outlive a failed read', async () => {
		const { airing } = book(() => Promise.reject(new Error('down')), {
			memory: new Map([['k1', due(NOW / 1000 - 60)]])
		});
		airing.want(current('k1'));
		await airing.settled(current('k1'));
		expect(airing.airing('k1')).toBeNull();
	});

	it('is drawn while its next airing is still ahead', () => {
		const ahead = due(NOW / 1000 + 3600);
		const { airing } = book(() => new Promise<AiringStatus>(() => {}), {
			memory: new Map([['k1', ahead]])
		});
		airing.want(current('k1'));
		expect(airing.held(current('k1'))).toBe(false);
		expect(airing.airing('k1')).toEqual(ahead);
	});
});

describe('the count the floor reads its pages against', () => {
	const SIX_OUT: AiringStatus = { aired: 6, next_episode: 7, next_airing_at: null, upcoming: [] };
	/** Kitsu's rows `a` to `b`, numbered within their season from
	 *  `a - on`, those up to `datedTo` dated as out. */
	const rows = (a: number, b: number, on: number, datedTo = b) =>
		Array.from({ length: b - a + 1 }, (_, i) => ({
			number: a + i,
			relative_number: a + i - on,
			airdate: a + i <= datedTo ? '2026-10-01' : null
		}));
	async function airingShow(extra: Partial<ContinueAiringDeps> = {}) {
		const made = book(() => Promise.resolve(SIX_OUT), extra);
		made.airing.want(current('k1'));
		await vi.waitFor(() => expect(made.changed).toEqual(['k1']));
		return made;
	}
	/** The show with the six out already known, as a later visit draws
	 *  it, the read again still out. */
	function knownShow(extra: Partial<ContinueAiringDeps> = {}) {
		const made = book(() => new Promise<AiringStatus>(() => {}), {
			memory: new Map([['k1', SIX_OUT]]),
			...extra
		});
		made.airing.want(current('k1'));
		return made;
	}

	it('takes back the dates of a page read before any count, once a count reads it numbered on', async () => {
		// Six of twelve out, and Kitsu's 13 to 24, all dated, are those
		// twelve. Read with no count, nothing tells the list numbered on.
		const floorMemory = new Map<string, number>();
		const { airing, changed } = await airingShow({ floorMemory });
		airing.notePage('k1', rows(13, 24, 12), 1);
		expect(airing.airing('k1')?.aired).toBe(24);
		airing.noteCount('k1', 6);
		expect(airing.airing('k1')?.aired).toBe(6);
		expect(changed).toEqual(['k1', 'k1', 'k1']);
		expect(floorMemory.get('k1') ?? 0).toBe(0);
	});

	it('reads a page by the count as it stands when the page lands', async () => {
		const { airing, changed } = await airingShow();
		airing.noteCount('k1', 13);
		airing.notePage('k1', rows(13, 25, 12), 1);
		expect(airing.airing('k1')).toEqual(SIX_OUT);
		expect(changed).toEqual(['k1']);
	});

	it('takes the dates of a page once a changed count reads it by number', async () => {
		// Twenty-four announced, listed 13 to 36: against the six out it is
		// numbered on, against the 24 a list that leaves out its first
		// twelve, as the show page reads it then.
		const { airing } = await airingShow();
		airing.noteCount('k1', 6);
		airing.notePage('k1', rows(13, 32, 12, 18), 1);
		expect(airing.airing('k1')?.aired).toBe(6);
		airing.noteCount('k1', 24);
		expect(airing.airing('k1')?.aired).toBe(18);
	});

	it('keeps the count it knows when handed none', async () => {
		const { airing } = await airingShow();
		airing.noteCount('k1', 6);
		airing.noteCount('k1', null);
		airing.notePage('k1', rows(13, 24, 12), 1);
		expect(airing.airing('k1')?.aired).toBe(6);
	});

	it("moves no floor a drawn card stands on when the count changes, and keeps the count's for the next visit", async () => {
		const memory = new Map<string, AiringStatus>();
		const floorMemory = new Map<string, number>();
		const pageMemory = new Map<string, FloorPages>();
		const shared = { memory, floorMemory, pageMemory };
		const { airing, changed } = await airingShow({ ...shared, drawn: () => true });
		airing.notePage('k1', rows(13, 24, 12), 1);
		expect(airing.airing('k1')?.aired).toBe(24);
		airing.noteCount('k1', 6);
		// Drawn on 24's floor, the card stays where it is for the visit.
		expect(airing.airing('k1')?.aired).toBe(24);
		expect(changed).toEqual(['k1', 'k1']);
		// The next visit reads the pages against the count.
		const next = book(() => new Promise<AiringStatus>(() => {}), shared);
		next.airing.want(current('k1'));
		expect(next.airing.airing('k1')?.aired).toBe(6);
	});

	it("raises a drawn card's floor by a page that lands, read against the count", async () => {
		const { airing } = await airingShow({ drawn: () => true });
		airing.noteCount('k1', 6);
		airing.notePage('k1', rows(13, 24, 12), 1);
		expect(airing.airing('k1')?.aired).toBe(6);
		airing.notePage('k1', rows(1, 8, 0), 1);
		expect(airing.airing('k1')?.aired).toBe(8);
	});

	it('reads the pages an earlier visit read against a count this visit learns', async () => {
		const memory = new Map<string, AiringStatus>();
		const floorMemory = new Map<string, number>();
		const pageMemory = new Map<string, FloorPages>();
		const shared = { memory, floorMemory, pageMemory };
		const first = await airingShow(shared);
		first.airing.notePage('k1', rows(13, 24, 12), 1);
		const next = book(() => new Promise<AiringStatus>(() => {}), shared);
		next.airing.want(current('k1'));
		expect(next.airing.airing('k1')?.aired).toBe(24);
		next.airing.noteCount('k1', 6);
		expect(next.airing.airing('k1')?.aired).toBe(6);
		expect(next.changed).toEqual(['k1']);
	});

	/** A page of a list starting at `from`, numbered within its season
	 *  from `from - on`, `dated` of its rows dated as out. */
	const notes = fc.record({
		page: fc.integer({ min: 1, max: 3 }),
		from: fc.integer({ min: 1, max: 60 }),
		length: fc.integer({ min: 1, max: 20 }),
		on: fc.integer({ min: 0, max: 30 }),
		dated: fc.integer({ min: 0, max: 20 })
	});
	type Note = { page: number; from: number; length: number; on: number; dated: number };
	type Step = { note: Note } | { count: number | null };
	const steps: fc.Arbitrary<Step[]> = fc.array(
		fc.oneof(
			notes.map((note): Step => ({ note })),
			fc.option(fc.integer({ min: 1, max: 60 }), { nil: null }).map((count): Step => ({ count }))
		),
		{ maxLength: 12 }
	);
	const rowsOf = (n: Note) => rows(n.from, n.from + n.length - 1, n.on, n.from + n.dated - 1);
	/** What the show page's rule gives for the pages read, against the
	 *  last count known, over the six the schedule says are out. */
	function expected(made: Step[]): number {
		let count: number | null = null;
		const pages: [number, ReturnType<typeof rowsOf>][] = [];
		for (const step of made) {
			if ('note' in step) pages.push([step.note.page, rowsOf(step.note)]);
			else if (step.count !== null) count = step.count;
		}
		const floor = datedAired(
			pages.map(([page, r]) => pageByNumber(page, r, count)),
			NOW
		);
		return Math.max(6, floor);
	}

	it('stands, with no card drawn, where the last count known reads every page read (property)', () => {
		fc.assert(
			fc.property(steps, (made) => {
				const { airing } = knownShow();
				for (const step of made)
					if ('note' in step) airing.notePage('k1', rowsOf(step.note), step.note.page);
					else airing.noteCount('k1', step.count);
				expect(airing.airing('k1')?.aired).toBe(expected(made));
			}),
			{ numRuns: 200 }
		);
	});

	it('moves under a drawn card only by a page that lands, read against the count, and leaves the next visit what the last count gives (property)', () => {
		fc.assert(
			fc.property(steps, (made) => {
				const floorMemory = new Map<string, number>();
				const { airing } = knownShow({ floorMemory, drawn: () => true });
				let floor = 0;
				let count: number | null = null;
				for (const step of made) {
					if ('note' in step) {
						airing.notePage('k1', rowsOf(step.note), step.note.page);
						const page = pageByNumber(step.note.page, rowsOf(step.note), count);
						floor = Math.max(floor, datedAired([page], NOW));
					} else {
						airing.noteCount('k1', step.count);
						count = step.count ?? count;
					}
					expect(airing.airing('k1')?.aired).toBe(Math.max(6, floor));
				}
				expect(Math.max(6, floorMemory.get('k1') ?? 0)).toBe(expected(made));
			}),
			{ numRuns: 200 }
		);
	});
});

describe('a later visit, and a card that stops being drawn', () => {
	const SIX_OUT: AiringStatus = { aired: 6, next_episode: 7, next_airing_at: null, upcoming: [] };
	const rows = (a: number, b: number, on: number, datedTo = b) =>
		Array.from({ length: b - a + 1 }, (_, i) => ({
			number: a + i,
			relative_number: a + i - on,
			airdate: a + i <= datedTo ? '2026-10-01' : null
		}));
	/** A later visit: the six out known, the pages proving `proved`, the
	 *  last visit standing on `last`. */
	function laterVisit(
		proved: number,
		last: number | undefined,
		extra: Partial<ContinueAiringDeps> = {}
	) {
		const made = book(() => new Promise<AiringStatus>(() => {}), {
			memory: new Map([['k1', SIX_OUT]]),
			floorMemory: new Map([['k1', proved]]),
			visitMemory: new Map(last === undefined ? [] : [['k1', last]]),
			...extra
		});
		made.airing.want(current('k1'));
		return made;
	}

	it('starts from where the last visit stood, as far as a remembered card of the show offers', () => {
		// The last visit stood on 8, which a page read before the count
		// dated; the count since reads it numbered on, and the pages prove
		// 6. Remembered offering 7, the card is drawn on it at once: the
		// visit stands on 7, so it keeps offering 7.
		const { airing } = laterVisit(6, 8, { rememberedEpisode: () => 7, drawn: () => true });
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it('starts from what the pages prove when the remembered card offers no further', () => {
		const { airing } = laterVisit(6, 8, { rememberedEpisode: () => 6, drawn: () => true });
		expect(airing.airing('k1')?.aired).toBe(6);
	});

	it('starts no further than the last visit stood, whatever the remembered card offers', () => {
		const { airing } = laterVisit(6, 8, { rememberedEpisode: () => 9, drawn: () => true });
		expect(airing.airing('k1')?.aired).toBe(8);
	});

	it('starts from what the pages prove with no card remembered', () => {
		const { airing } = laterVisit(6, 8);
		expect(airing.airing('k1')?.aired).toBe(6);
	});

	it('keeps where it started for the visit, as the remembered cards change', () => {
		let remembered: number | null = 7;
		const { airing } = laterVisit(6, 8, {
			rememberedEpisode: () => remembered,
			drawn: () => true
		});
		expect(airing.airing('k1')?.aired).toBe(7);
		// This visit's own looks are remembered as its details land.
		remembered = 6;
		expect(airing.airing('k1')?.aired).toBe(7);
		airing.noteCount('k1', 8);
		expect(airing.airing('k1')?.aired).toBe(7);
	});

	it('leaves the next visit the floor this one stood on', async () => {
		const visitMemory = new Map<string, number>();
		const made = book(() => Promise.resolve(SIX_OUT), { visitMemory, drawn: () => true });
		made.airing.want(current('k1'));
		await vi.waitFor(() => expect(made.changed).toEqual(['k1']));
		// Read before any count, the page dates the card on to 8; the
		// count since reads it numbered on, but the drawn card keeps 8.
		made.airing.notePage('k1', rows(13, 24, 12, 20), 1);
		made.airing.noteCount('k1', 8);
		expect(made.airing.airing('k1')?.aired).toBe(20);
		expect(visitMemory.get('k1')).toBe(20);
	});

	it('starts within what the pages prove and where the last visit stood (property)', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 30 }),
				fc.option(fc.integer({ min: 0, max: 30 }), { nil: undefined }),
				fc.option(fc.integer({ min: 1, max: 30 }), { nil: null }),
				(proved, last, remembered) => {
					const { airing } = laterVisit(proved, last, {
						rememberedEpisode: () => remembered,
						drawn: () => remembered !== null
					});
					const start =
						remembered === null || last === undefined
							? proved
							: Math.max(proved, Math.min(remembered, last));
					expect(airing.airing('k1')?.aired).toBe(Math.max(6, start));
				}
			),
			{ numRuns: 200 }
		);
	});

	it('stands where the pages prove once no card of the show is drawn', async () => {
		let drawn = true;
		const made = book(() => Promise.resolve(SIX_OUT), { drawn: () => drawn });
		made.airing.want(current('k1'));
		await vi.waitFor(() => expect(made.changed).toEqual(['k1']));
		made.airing.notePage('k1', rows(13, 24, 12, 20), 1);
		made.airing.noteCount('k1', 8);
		expect(made.airing.airing('k1')?.aired).toBe(20);
		// The card's pin was dropped (its answer moved it): the floor stands
		// where the pages prove against the count, which reads the page
		// numbered on and takes none of its dates, and the cards hear.
		drawn = false;
		made.airing.released('k1');
		expect(made.airing.airing('k1')?.aired).toBe(6);
		expect(made.changed.at(-1)).toBe('k1');
		expect(made.changed).toHaveLength(3);
	});

	it('stays under a card of the show still drawn when another stops', async () => {
		const made = book(() => Promise.resolve(SIX_OUT), { drawn: () => true });
		made.airing.want(current('k1'));
		await vi.waitFor(() => expect(made.changed).toEqual(['k1']));
		made.airing.notePage('k1', rows(13, 24, 12, 20), 1);
		made.airing.noteCount('k1', 8);
		made.airing.released('k1');
		expect(made.airing.airing('k1')?.aired).toBe(20);
	});
});
