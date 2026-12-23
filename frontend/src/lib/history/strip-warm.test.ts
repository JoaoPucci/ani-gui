import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '$lib/api';
import fc from 'fast-check';
import {
	STRIP_WARM_MAX,
	createWarmWatch,
	stripWarmIds,
	seedTitleMatched,
	titleMatchedIds,
	warmContinueStrip,
	warmTitleMatched
} from './strip-warm';
import type { WarmInFlight, WarmOutcome } from './strip-warm';

function row(id: string, kitsu?: string): HistoryEntry {
	return { id, ep_no: '1', title: id, ...(kitsu === undefined ? {} : { kitsu_id: kitsu }) };
}

describe('stripWarmIds', () => {
	it('takes the Kitsu id each row recorded, in the strip order, once each', () => {
		const history = [row('a', '12'), row('b'), row('c', '21'), row('d', '12'), row('e', '')];
		expect(stripWarmIds(history)).toEqual(['12', '21']);
	});

	it('takes no more than a page of ids', () => {
		const history = Array.from({ length: STRIP_WARM_MAX + 5 }, (_, i) => row(`r${i}`, `${i + 1}`));
		const ids = stripWarmIds(history);
		expect(ids).toHaveLength(STRIP_WARM_MAX);
		expect(ids[0]).toBe('1');
	});
});

describe('titleMatchedIds', () => {
	const none = new Set<string>();

	it('takes the show each row matched by title, in the strip order, once each', () => {
		const history = [row('a'), row('b', '12'), row('c'), row('d'), row('e', '')];
		const matches = {
			a: { id: '31' },
			b: { id: '12' },
			c: { id: '33' },
			d: { id: '31' },
			e: { id: '35' }
		};
		expect(titleMatchedIds(history, matches, none)).toEqual(['31', '33', '35']);
	});

	it('leaves out a row that matched nothing, or whose match has not landed', () => {
		const history = [row('a'), row('b'), row('c')];
		expect(titleMatchedIds(history, { a: null, c: { id: '33' } }, none)).toEqual(['33']);
	});

	it('leaves out a show a warm already carried', () => {
		const history = [row('a', '12'), row('b'), row('c')];
		const matches = { a: { id: '12' }, b: { id: '12' }, c: { id: '33' } };
		expect(titleMatchedIds(history, matches, new Set(['12']))).toEqual(['33']);
	});

	it('takes no more than a page of ids', () => {
		const history = Array.from({ length: STRIP_WARM_MAX + 5 }, (_, i) => row(`r${i}`));
		const matches = Object.fromEntries(history.map((h, i) => [h.id, { id: `${i + 1}` }]));
		const ids = titleMatchedIds(history, matches, none);
		expect(ids).toHaveLength(STRIP_WARM_MAX);
		expect(ids[0]).toBe('1');
	});

	it('takes, for any strip, exactly the uncarried shows its title-matched rows matched', () => {
		const rowArb = fc.record({
			recorded: fc.option(fc.constantFrom('1', '2', '3'), { nil: undefined }),
			matched: fc.option(fc.constantFrom('1', '2', '3', '4', '5'), { nil: null })
		});
		fc.assert(
			fc.property(
				fc.array(rowArb, { maxLength: 70 }),
				fc.subarray(['1', '2', '3', '4', '5']),
				(rows, carriedIds) => {
					const history = rows.map((r, i) => row(`r${i}`, r.recorded));
					const matches = Object.fromEntries(
						rows.map((r, i) => [`r${i}`, r.matched === null ? null : { id: r.matched }])
					);
					const carried = new Set(carriedIds);
					const ids = titleMatchedIds(history, matches, carried);
					const expected = [
						...new Set(
							rows
								.filter((r) => !r.recorded && r.matched !== null)
								.map((r) => r.matched as string)
								.filter((id) => !carried.has(id))
						)
					].slice(0, STRIP_WARM_MAX);
					expect(ids).toEqual(expected);
				}
			)
		);
	});
});

describe('seedTitleMatched', () => {
	it('hands the backend the shows matched by title once, with the page signal', () => {
		const seed = vi.fn(() => Promise.resolve());
		const signal = new AbortController().signal;
		const sent = seedTitleMatched(
			[row('a', '12'), row('b'), row('c')],
			{ a: { id: '12' }, b: { id: '32' }, c: { id: '33' } },
			new Set(['12']),
			{ seed, signal }
		);
		expect(seed).toHaveBeenCalledTimes(1);
		expect(seed).toHaveBeenCalledWith(['32', '33'], { signal });
		expect(sent).toEqual(['32', '33']);
	});

	it('hands nothing on when no row was matched by title, or every show was carried', () => {
		const seed = vi.fn(() => Promise.resolve());
		expect(seedTitleMatched([row('a', '12')], { a: { id: '12' } }, new Set(), { seed })).toBeNull();
		expect(seedTitleMatched([row('b')], { b: { id: '32' } }, new Set(['32']), { seed })).toBeNull();
		expect(seed).not.toHaveBeenCalled();
	});

	it('swallows a failed seed: the cards check on their own', async () => {
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		seedTitleMatched([row('b')], { b: { id: '32' } }, new Set(), {
			seed: () => Promise.reject(new Error('down'))
		});
		await new Promise((r) => setTimeout(r, 0));
		process.off('unhandledRejection', unhandled);
		expect(unhandled).not.toHaveBeenCalled();
	});
});

describe('warmTitleMatched', () => {
	it('asks the backend once for the shows matched by title, with the page signal', async () => {
		const warm = vi.fn(() => Promise.resolve());
		const signal = new AbortController().signal;
		const sent = warmTitleMatched(
			[row('a', '12'), row('b'), row('c')],
			{ a: { id: '12' }, b: { id: '32' }, c: { id: '33' } },
			new Set(['12']),
			{ warm, signal }
		);
		expect(warm).toHaveBeenCalledTimes(1);
		expect(warm).toHaveBeenCalledWith(['32', '33'], { signal });
		expect([...(sent?.ids ?? [])]).toEqual(['32', '33']);
		await expect(sent?.settled).resolves.toBe('answered');
	});

	it('asks nothing when no row was matched by title, or every show was carried', () => {
		const warm = vi.fn(() => Promise.resolve());
		expect(warmTitleMatched([row('a', '12')], { a: { id: '12' } }, new Set(), { warm })).toBeNull();
		expect(warmTitleMatched([row('b')], { b: { id: '32' } }, new Set(['32']), { warm })).toBeNull();
		expect(warm).not.toHaveBeenCalled();
	});

	it('ends failed when the warm fails, leaving the cards to fill on their own', async () => {
		const sent = warmTitleMatched([row('b')], { b: { id: '32' } }, new Set(), {
			warm: () => Promise.reject(new Error('down'))
		});
		await expect(sent?.settled).resolves.toBe('failed');
	});
});

describe('warmContinueStrip', () => {
	it('asks the backend once for the whole strip, with the page signal', () => {
		const warm = vi.fn(() => Promise.resolve());
		const signal = new AbortController().signal;
		warmContinueStrip([row('a', '12'), row('b', '21')], { warm, signal });
		expect(warm).toHaveBeenCalledTimes(1);
		expect(warm).toHaveBeenCalledWith(['12', '21'], { signal });
	});

	it('asks nothing for a strip with no recorded ids', () => {
		const warm = vi.fn(() => Promise.resolve());
		warmContinueStrip([row('a')], { warm });
		expect(warm).not.toHaveBeenCalled();
	});

	it('swallows a failed warm: the cards fill on their own', async () => {
		const warm = vi.fn(() => Promise.reject(new Error('down')));
		const unhandled = vi.fn();
		process.on('unhandledRejection', unhandled);
		warmContinueStrip([row('a', '12')], { warm });
		await new Promise((r) => setTimeout(r, 0));
		process.off('unhandledRejection', unhandled);
		expect(unhandled).not.toHaveBeenCalled();
	});
});

describe('warmContinueStrip answer', () => {
	it('names the shows it carries, and ends answered or failed', async () => {
		const ok = warmContinueStrip([row('a', '12'), row('b', '21')], {
			warm: () => Promise.resolve()
		});
		expect([...(ok?.ids ?? [])]).toEqual(['12', '21']);
		await expect(ok?.settled).resolves.toBe('answered');
		const down = warmContinueStrip([row('a', '12')], {
			warm: () => Promise.reject(new Error('x'))
		});
		await expect(down?.settled).resolves.toBe('failed');
		expect(warmContinueStrip([row('a')], { warm: () => Promise.resolve() })).toBeNull();
	});
});

describe('createWarmWatch', () => {
	function warmOf(ids: string[]) {
		let end: (o: WarmOutcome) => void = () => {};
		const settled = new Promise<WarmOutcome>((r) => (end = r));
		const warm: WarmInFlight = { ids: new Set(ids), settled };
		return { warm, end };
	}
	const tick = () => new Promise((r) => setTimeout(r, 0));

	it('answers the warm still out for a show it carries', async () => {
		const watch = createWarmWatch();
		const { warm, end } = warmOf(['12', '21']);
		watch.track(warm);
		const pending = watch.pendingFor('12');
		expect(pending).not.toBeNull();
		end('answered');
		await expect(pending).resolves.toBe('answered');
	});

	it('answers none for a show no warm carries', () => {
		const watch = createWarmWatch();
		watch.track(warmOf(['12']).warm);
		expect(watch.pendingFor('99')).toBeNull();
	});

	it('answers none once the warm has ended, answered or failed', async () => {
		for (const outcome of ['answered', 'failed'] as const) {
			const watch = createWarmWatch();
			const { warm, end } = warmOf(['12']);
			watch.track(warm);
			end(outcome);
			await tick();
			expect(watch.pendingFor('12'), outcome).toBeNull();
		}
	});

	it('answers none before any warm, and ignores a strip that sent none', () => {
		const watch = createWarmWatch();
		expect(watch.pendingFor('12')).toBeNull();
		watch.track(null);
		expect(watch.pendingFor('12')).toBeNull();
	});

	it('keeps an earlier warm still out when Home sends another', async () => {
		const watch = createWarmWatch();
		const first = warmOf(['12']);
		const second = warmOf(['21']);
		watch.track(first.warm);
		watch.track(second.warm);
		expect(watch.pendingFor('12')).not.toBeNull();
		expect(watch.pendingFor('21')).not.toBeNull();
		first.end('answered');
		await tick();
		expect(watch.pendingFor('12')).toBeNull();
		expect(watch.pendingFor('21')).not.toBeNull();
	});
});
