// Home's cards read again in place after a link.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { HistoryEntry } from '$lib/api';
import { rereadLinked } from './reread-linked';

const row = (id: string, kitsu_id?: string): HistoryEntry => ({
	id,
	title: id,
	ep_no: '1',
	...(kitsu_id ? { kitsu_id } : {})
});

describe('rereadLinked', () => {
	it('matches again the rows whose recorded show changed, in Continue order', async () => {
		const before = [row('a'), row('b'), row('c', '9')];
		const after = [row('a', '5'), row('b'), row('c')];
		const rematch = vi.fn();
		const next = await rereadLinked(before, {
			list: async () => after,
			order: (rows) => [...rows].reverse(),
			rematch
		});
		expect(next.map((h) => h.id)).toEqual(['c', 'b', 'a']);
		expect(rematch.mock.calls.map(([h]) => h.id).sort()).toEqual(['a', 'c']);
	});

	it('matches a row it had not seen', async () => {
		const rematch = vi.fn();
		await rereadLinked([], { list: async () => [row('a')], order: (r) => r, rematch });
		expect(rematch).toHaveBeenCalledWith(row('a'));
	});

	it('tells, and does not match again, the rows of the same show whose episode moved', async () => {
		const before = [row('a', '5'), row('b', '6'), row('c')];
		const after = [{ ...row('a', '5'), ep_no: '3' }, row('b', '7'), { ...row('c'), ep_no: '2' }];
		const rematch = vi.fn();
		const moved = vi.fn();
		await rereadLinked(before, { list: async () => after, order: (r) => r, rematch, moved });
		expect(rematch.mock.calls.map(([h]) => h.id)).toEqual(['b']);
		expect(moved.mock.calls.map(([h]) => [h.id, h.ep_no])).toEqual([
			['a', '3'],
			['c', '2']
		]);
	});

	it('tells exactly the rows of the same show whose episode is not what it was', async () => {
		const ids = ['a', 'b', 'c', 'd'];
		const kitsu = fc.option(fc.constantFrom('1', '2'), { nil: undefined });
		const ep = fc.constantFrom('1', '2');
		await fc.assert(
			fc.asyncProperty(
				fc.tuple(...ids.map(() => fc.tuple(kitsu, ep))),
				fc.tuple(...ids.map(() => fc.tuple(kitsu, ep))),
				async (was, now) => {
					const moved = vi.fn();
					const at = (i: number, [k, e]: [string | undefined, string]) => ({
						...row(ids[i], k),
						ep_no: e
					});
					await rereadLinked(
						was.map((w, i) => at(i, w)),
						{
							list: async () => now.map((n, i) => at(i, n)),
							order: (r) => r,
							rematch: () => {},
							moved
						}
					);
					const expected = ids.filter((_, i) => was[i][0] === now[i][0] && was[i][1] !== now[i][1]);
					expect(moved.mock.calls.map(([h]) => h.id)).toEqual(expected);
				}
			)
		);
	});

	it('matches again exactly the rows whose recorded show is not what it was', async () => {
		const ids = ['a', 'b', 'c', 'd'];
		const kitsu = fc.option(fc.constantFrom('1', '2'), { nil: undefined });
		await fc.assert(
			fc.asyncProperty(
				fc.tuple(...ids.map(() => kitsu)),
				fc.tuple(...ids.map(() => kitsu)),
				async (was, now) => {
					const rematch = vi.fn();
					await rereadLinked(
						ids.map((id, i) => row(id, was[i])),
						{ list: async () => ids.map((id, i) => row(id, now[i])), order: (r) => r, rematch }
					);
					const expected = ids.filter((_, i) => was[i] !== now[i]);
					expect(rematch.mock.calls.map(([h]) => h.id)).toEqual(expected);
				}
			)
		);
	});
});
