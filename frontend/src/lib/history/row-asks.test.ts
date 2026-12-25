// Where a Continue card goes, asked of the backend for its row: a card
// that throws as it takes its answer is a row whose ask failed, asked
// again on the pauses, and a row that leaves stops being asked.

import { describe, expect, it, vi } from 'vitest';
import type { KitsuAnimeRef } from '$lib/api';
import type { StepsAsk } from '$lib/availability/steps';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { askFakeSteps } from '../../test/steps-fake';
import { createRowAsks } from './row-asks';

function makeMatch(id: string): KitsuAnimeRef {
	return kitsuRefAnswer({
		id,
		slug: `slug-${id}`,
		canonical_title: `Title ${id}`,
		titles: {},
		episode_count: 24,
		subtype: 'TV',
		status: 'current',
		poster_image: null,
		start_date: null
	});
}

describe('createRowAsks — a card that cannot take where it goes', () => {
	it('is a row whose ask failed: said once, and asked again on the pauses until it takes it', async () => {
		vi.useFakeTimers();
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		try {
			let requests = 0;
			const rowAsk = createRowAsks({
				steps: (asks: StepsAsk[]) => {
					requests += 1;
					return askFakeSteps(asks);
				},
				signal: new AbortController().signal
			});
			let throwing = true;
			const placed: number[] = [];
			rowAsk('h1', { ep_no: '5' }, makeMatch('k1'), 12, (t) => {
				if (throwing) {
					throwing = false;
					throw new Error('unplaceable');
				}
				placed.push(t.nextEpisode);
			});
			await vi.advanceTimersByTimeAsync(0);
			expect(requests).toBe(1);
			expect(placed).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(5_000);
			expect(requests).toBe(2);
			expect(placed).toEqual([6]);
			// Taken: nothing more is asked.
			await vi.advanceTimersByTimeAsync(300_000);
			expect(requests).toBe(2);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
			vi.useRealTimers();
		}
	});
});

describe('createRowAsks — a failed row the page no longer shows', () => {
	it('is asked no more, even once the page shows it again', async () => {
		vi.useFakeTimers();
		try {
			const shown = new Set(['h1', 'h2']);
			const requests: number[] = [];
			const rowAsk = createRowAsks({
				steps: (asks: StepsAsk[]) => {
					requests.push(asks.length);
					return Promise.reject(new Error('sidecar gone'));
				},
				present: (id) => shown.has(id),
				signal: new AbortController().signal
			});
			rowAsk('h1', { ep_no: '5' }, makeMatch('k1'), 12, () => {});
			rowAsk('h2', { ep_no: '2' }, makeMatch('k2'), 12, () => {});
			await vi.advanceTimersByTimeAsync(0);
			expect(requests).toEqual([1, 1]);
			shown.delete('h1');
			await vi.advanceTimersByTimeAsync(5_000);
			expect(requests).toEqual([1, 1, 1]);
			// Back in the page without being asked anew: its failed ask
			// ended when the row left.
			shown.add('h1');
			await vi.advanceTimersByTimeAsync(15_000);
			expect(requests).toEqual([1, 1, 1, 1]);
		} finally {
			vi.useRealTimers();
		}
	});
});

describe('createRowAsks — a failed row the page no longer reads as it was asked', () => {
	type Row = { ep_no: string; kitsu_id?: string };
	const cases: {
		name: string;
		leave: (rows: Map<string, Row>) => void;
		back: (rows: Map<string, Row>) => void;
	}[] = [
		{
			name: 'gone from the rows',
			leave: (rows) => rows.delete('h1'),
			back: (rows) => rows.set('h1', { ep_no: '5', kitsu_id: 'k1' })
		},
		{
			name: 'linked to another show',
			leave: (rows) => rows.set('h1', { ep_no: '5', kitsu_id: 'k9' }),
			back: (rows) => rows.set('h1', { ep_no: '5', kitsu_id: 'k1' })
		}
	];
	for (const { name, leave, back } of cases) {
		it(`is asked no more once ${name}, even once it reads as it was again`, async () => {
			vi.useFakeTimers();
			try {
				const rows = new Map<string, Row>([
					['h1', { ep_no: '5', kitsu_id: 'k1' }],
					['h2', { ep_no: '2', kitsu_id: 'k2' }]
				]);
				const requests: number[] = [];
				const rowAsk = createRowAsks({
					steps: (asks: StepsAsk[]) => {
						requests.push(asks.length);
						return Promise.reject(new Error('sidecar gone'));
					},
					historyById: rows,
					signal: new AbortController().signal
				});
				rowAsk('h1', rows.get('h1')!, makeMatch('k1'), 12, () => {});
				rowAsk('h2', rows.get('h2')!, makeMatch('k2'), 12, () => {});
				await vi.advanceTimersByTimeAsync(0);
				leave(rows);
				await vi.advanceTimersByTimeAsync(5_000);
				expect(requests).toEqual([1, 1, 1]);
				back(rows);
				await vi.advanceTimersByTimeAsync(15_000);
				expect(requests).toEqual([1, 1, 1, 1]);
			} finally {
				vi.useRealTimers();
			}
		});
	}
});
