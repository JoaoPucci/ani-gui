import { describe, expect, it, vi } from 'vitest';

import type { AiringStatus } from '$lib/api';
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
	const airing = createContinueAiring({
		read,
		onChange: (id) => changed.push(id),
		now: () => NOW,
		...extra
	});
	return { airing, changed };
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
		await expect(airing.settled({ id: 'k1', status: 'finished' })).resolves.toBeNull();
		expect(airing.airing('k1')).toBeNull();
	});

	it('leaves a show whose schedule could not be read unknown, which gates nothing', async () => {
		const { airing, changed } = book(() => Promise.reject(new Error('down')));
		airing.want(current('k1'));
		await expect(airing.settled(current('k1'))).resolves.toBeNull();
		expect(airing.airing('k1')).toBeNull();
		expect(changed).toEqual([]);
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
		await expect(waited).resolves.toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it('lets a click read a show no row asked about yet', async () => {
		const read = vi.fn(() => Promise.resolve(FIVE_OUT));
		const { airing } = book(read);
		await expect(airing.settled(current('k1'))).resolves.toEqual(FIVE_OUT);
		expect(read).toHaveBeenCalledTimes(1);
	});

	it("answers a click with the floor the card's pages proved", async () => {
		const { airing, changed } = book(() => Promise.resolve(FIVE_OUT));
		airing.want(current('k1'));
		await vi.waitFor(() => expect(changed).toEqual(['k1']));
		airing.notePage('k1', [dated(7, '2026-12-16')]);
		await expect(airing.settled(current('k1'))).resolves.toMatchObject({ aired: 7 });
	});

	it('dates pages by the clock when given none', async () => {
		const changed: string[] = [];
		const airing = createContinueAiring({
			read: () => Promise.resolve(FIVE_OUT),
			onChange: (id) => changed.push(id)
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
