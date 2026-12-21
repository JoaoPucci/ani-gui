// A card matched again after the cards were read is settled from a
// match nobody holds the promise of. A step that throws as the match
// lands (publishing it, forgetting the former show) is logged once,
// nothing rejects, and the card is no longer taken for one leaving its
// show.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { createCardRelink, type CardRelinkDeps } from './card-relink';

afterEach(() => vi.restoreAllMocks());

const row = (id: string, kitsu_id?: string): HistoryEntry => ({
	id,
	title: id,
	ep_no: '1',
	...(kitsu_id ? { kitsu_id } : {})
});
const ref = (id: string) => ({ id }) as unknown as KitsuAnimeRef;
const flush = () => new Promise((r) => setTimeout(r, 0));

function relink(over: Partial<CardRelinkDeps>) {
	let history = [row('a')];
	const deps: CardRelinkDeps = {
		offerStands: async () => false,
		settled: new Set<string>(),
		current: () => history,
		list: async () => [row('a', '5')],
		order: (r) => r,
		setHistory: (r) => {
			history = r;
		},
		resolveMatch: async (h) => ref(h.kitsu_id ?? 'guess'),
		publish: () => {},
		forget: () => {},
		...over
	};
	return createCardRelink(deps);
}

describe('a rematched card whose settling throws', () => {
	for (const [name, over] of [
		[
			'publishing its match',
			{
				publish: () => {
					throw new Error('publish threw');
				}
			}
		],
		[
			'working out its match, as it starts',
			{
				resolveMatch: () => {
					throw new Error('resolveMatch threw');
				}
			}
		]
	] as const) {
		it(`is logged once and settles the card when ${name} throws`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				const r = relink(over as Partial<CardRelinkDeps>);
				expect(await r.stillGuessed('a', 'g')).toBe(false);
				await flush();
				await flush();
				// The card is matched as it is, not as one leaving its show.
				expect(r.since()('a')).toBe(true);
				expect(escaped).toEqual([]);
				expect(logged).toHaveBeenCalledTimes(name.startsWith('publishing') ? 1 : 0);
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	}
});
