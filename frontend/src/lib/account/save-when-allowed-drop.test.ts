// A write whose connection dropped, tried again on the schedule
// `connection-drop.ts` gives, when the caller asks for it.

import { describe, expect, it, vi } from 'vitest';

import { saveWhenAllowed, SupersededError } from './save-when-allowed';
import { DROP_RETRY_GAPS_S } from './connection-drop';

/** The backend could not reach the tracker. */
const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ kind: 'network', key: 'error.network.unreachable' })
	});

/** The tracker refused the write. */
const refused = () =>
	Object.assign(new Error('rejected'), {
		status: 422,
		detail: JSON.stringify({ kind: 'tracker_rejected', key: 'error.account.tracker_rejected' })
	});

/** AniList holding the write back for `secs`. */
const busy = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: JSON.stringify({ retry_after_secs: secs })
	});

function deps() {
	const waits: number[] = [];
	const said: string[] = [];
	return {
		waits,
		said,
		wait: async (ms: number) => {
			waits.push(ms);
		},
		notify: (seconds: number) => said.push(`busy ${seconds}`),
		dropped: { notify: () => said.push('dropped') }
	};
}

describe('a write whose connection dropped', () => {
	it('fails as it came when the caller does not ask for it to be tried again', async () => {
		const d = deps();
		const attempt = vi.fn().mockRejectedValue(dropped());
		await expect(saveWhenAllowed(attempt, { notify: d.notify, wait: d.wait })).rejects.toThrow(
			'unreachable'
		);
		expect(attempt).toHaveBeenCalledTimes(1);
		expect(d.waits).toEqual([]);
	});

	it('says so, waits the first gap, and lands on the next try', async () => {
		const d = deps();
		const attempt = vi.fn().mockRejectedValueOnce(dropped()).mockResolvedValue('saved');
		expect(await saveWhenAllowed(attempt, d)).toBe('saved');
		expect(attempt).toHaveBeenCalledTimes(2);
		expect(d.waits).toEqual([DROP_RETRY_GAPS_S[0] * 1000]);
		expect(d.said).toEqual(['dropped']);
	});

	it('waits each gap of the schedule in turn and rethrows the last drop once it is spent', async () => {
		const d = deps();
		const last = dropped();
		const tries = DROP_RETRY_GAPS_S.length + 1;
		const attempt = vi.fn();
		for (let i = 1; i < tries; i += 1) attempt.mockRejectedValueOnce(dropped());
		attempt.mockRejectedValueOnce(last).mockResolvedValue('too late');
		await expect(saveWhenAllowed(attempt, d)).rejects.toBe(last);
		expect(attempt).toHaveBeenCalledTimes(tries);
		expect(d.waits).toEqual(DROP_RETRY_GAPS_S.map((s) => s * 1000));
		expect(d.said).toEqual(DROP_RETRY_GAPS_S.map(() => 'dropped'));
	});

	it('takes the schedule the caller gives', async () => {
		const d = deps();
		const attempt = vi.fn().mockRejectedValue(dropped());
		await expect(
			saveWhenAllowed(attempt, { ...d, dropped: { ...d.dropped, gaps: [1, 2] } })
		).rejects.toThrow('unreachable');
		expect(attempt).toHaveBeenCalledTimes(3);
		expect(d.waits).toEqual([1000, 2000]);
	});

	it('stops at a refusal on a later try, rethrown as it came', async () => {
		const d = deps();
		const no = refused();
		const attempt = vi.fn().mockRejectedValueOnce(dropped()).mockRejectedValueOnce(no);
		await expect(saveWhenAllowed(attempt, d)).rejects.toBe(no);
		expect(attempt).toHaveBeenCalledTimes(2);
		expect(d.waits).toEqual([DROP_RETRY_GAPS_S[0] * 1000]);
	});

	it('counts its drops apart from the rate limit refusals', async () => {
		// A drop, then AniList holding the write back, then a drop again: the
		// second drop waits the schedule's second gap, and the hold its own.
		const d = deps();
		const attempt = vi
			.fn()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(busy(3))
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		expect(await saveWhenAllowed(attempt, d)).toBe('saved');
		expect(d.waits).toEqual([DROP_RETRY_GAPS_S[0] * 1000, 3000, DROP_RETRY_GAPS_S[1] * 1000]);
		expect(d.said).toEqual(['dropped', 'busy 3', 'dropped']);
	});

	it('is dropped as superseded, unsent, when a newer write took it over during its wait', async () => {
		const d = deps();
		const attempt = vi.fn().mockRejectedValueOnce(dropped()).mockResolvedValue('saved');
		await expect(
			saveWhenAllowed(attempt, { ...d, stillWanted: () => false })
		).rejects.toBeInstanceOf(SupersededError);
		expect(attempt).toHaveBeenCalledTimes(1);
	});
});
