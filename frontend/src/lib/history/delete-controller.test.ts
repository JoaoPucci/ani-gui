import { afterEach, describe, expect, test, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { executeKitsuGroupDelete, remainingOf } from './delete-controller';
import {
	clearRowPositions,
	clearShowPositions,
	readPosition,
	savePosition,
	snapshotPositions,
	type PositionStorage
} from '$lib/play/watch-position';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import type { ConfirmDeleteDeps } from './delete-controller';
function memory(): PositionStorage {
	const data = new Map<string, string>();
	return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

function h(id: string): HistoryEntry {
	return {
		id,
		ep_no: '1',
		title: 'Stub',
		watched_at: 1,
		kitsu_id: ''
	};
}
/** A delete, and the forgetting of positions it leaves running. */
async function deleteAndForget(...args: Parameters<typeof executeKitsuGroupDelete>) {
	const result = await executeKitsuGroupDelete(...args);
	await result.forgetting;
	return result;
}
function m(id: string): KitsuAnimeRef {
	return kitsuRefAnswer({ id, canonical_title: 'Stub' });
}

describe('executeKitsuGroupDelete', () => {
	test('serializes backend deletes — next call starts only after the previous resolves', async () => {
		const callOrder: string[] = [];
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>(async (id: string) => {
			callOrder.push(`start:${id}`);
			await new Promise((r) => setTimeout(r, 5));
			callOrder.push(`end:${id}`);
		});
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };

		await deleteAndForget('aa-1', { history, matches, historyDelete });

		// Pin sequential order — aa-1 fully resolves before aa-2 starts.
		// A Promise.all regression would interleave starts.
		const aa1Start = callOrder.indexOf('start:aa-1');
		const aa1End = callOrder.indexOf('end:aa-1');
		const aa2Start = callOrder.indexOf('start:aa-2');
		expect(aa1Start).toBeLessThan(aa1End);
		expect(aa1End).toBeLessThan(aa2Start);
	});

	test('removes every Kitsu-group sibling from history and reports the removed ids', async () => {
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>().mockResolvedValue(undefined);

		const result = await deleteAndForget('aa-1', { history, matches, historyDelete });

		expect(result.removedIds.sort()).toEqual(['aa-1', 'aa-2']);
		expect(result.remainingHistory.map((e) => e.id)).toEqual(['aa-3']);
		expect(historyDelete).toHaveBeenCalledTimes(2);
	});

	test('with no resolved match, deletes only the clicked id', async () => {
		const history = [h('aa-1'), h('aa-2')];
		const matches = { 'aa-1': null, 'aa-2': m('k-1') };
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>().mockResolvedValue(undefined);

		const result = await deleteAndForget('aa-1', { history, matches, historyDelete });

		expect(result.removedIds).toEqual(['aa-1']);
		expect(result.remainingHistory.map((e) => e.id)).toEqual(['aa-2']);
		expect(historyDelete).toHaveBeenCalledTimes(1);
		expect(historyDelete).toHaveBeenCalledWith('aa-1');
	});

	test('singleton group (clicked entry resolves but no siblings share its Kitsu id)', async () => {
		const history = [h('aa-1'), h('aa-2')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-2') };
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>().mockResolvedValue(undefined);

		const result = await deleteAndForget('aa-1', { history, matches, historyDelete });

		expect(result.removedIds).toEqual(['aa-1']);
		expect(result.remainingHistory.map((e) => e.id)).toEqual(['aa-2']);
	});
});

describe('executeKitsuGroupDelete — kept positions', () => {
	test("forgets the removed show's kept positions once its rows are gone", async () => {
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };
		const order: string[] = [];
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>(async (id: string) => {
			order.push(`delete:${id}`);
		});
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>(
			(kitsuId: string) => {
				order.push(`forget:${kitsuId}`);
			}
		);

		await deleteAndForget('aa-1', { history, matches, historyDelete, forgetPositions });

		expect(order).toEqual(['delete:aa-1', 'delete:aa-2', 'forget:k-1']);
	});

	test('a failed delete forgets nothing', async () => {
		const history = [h('aa-1')];
		const matches = { 'aa-1': m('k-1') };
		const historyDelete = vi
			.fn<ConfirmDeleteDeps['historyDelete']>()
			.mockRejectedValue(new Error('down'));
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();

		await expect(
			executeKitsuGroupDelete('aa-1', { history, matches, historyDelete, forgetPositions })
		).rejects.toThrow('down');
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('a delete that fails at its first row leaves the strip as it was', async () => {
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };
		const applyRemaining = vi.fn<NonNullable<ConfirmDeleteDeps['applyRemaining']>>();
		await expect(
			executeKitsuGroupDelete('aa-1', {
				history,
				matches,
				historyDelete: vi
					.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
					.mockRejectedValue(new Error('down')),
				applyRemaining
			})
		).rejects.toThrow('down');
		expect(applyRemaining).not.toHaveBeenCalled();
	});

	test('a group delete that fails partway takes the rows it did delete off the strip, and still fails', async () => {
		// The clicked row's sibling was hidden behind it by the dedupe.
		// The first delete lands and the second is refused: the backend
		// has lost aa-1 and kept aa-2, and the strip has to say the same
		// rather than keep a card for a row that is gone.
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>(async (id: string) => {
			if (id === 'aa-2') throw new Error('down');
		});
		const applyRemaining = vi.fn<NonNullable<ConfirmDeleteDeps['applyRemaining']>>();
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const forgetRowPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetRowPositions']>>();
		await expect(
			executeKitsuGroupDelete('aa-1', {
				history,
				matches,
				historyDelete,
				applyRemaining,
				forgetPositions,
				forgetRowPositions
			})
		).rejects.toThrow('down');
		expect(historyDelete.mock.calls.map(([id]) => id)).toEqual(['aa-1', 'aa-2']);
		expect(applyRemaining).toHaveBeenCalledTimes(1);
		expect(applyRemaining).toHaveBeenCalledWith([h('aa-2'), h('aa-3')], ['aa-1']);
		// A failed delete forgets nothing, partway or not: the show still
		// has a row, so its positions are still a card's.
		expect(forgetPositions).not.toHaveBeenCalled();
		expect(forgetRowPositions).not.toHaveBeenCalled();
	});

	test('a partway failure reads the remaining rows off the strip as it stands then', async () => {
		const history = [h('aa-1'), h('aa-2')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1') };
		// A row read again while the deletes were out.
		const reread = [h('aa-1'), h('aa-2'), h('bb-9')];
		const applyRemaining = vi.fn<NonNullable<ConfirmDeleteDeps['applyRemaining']>>();
		await expect(
			executeKitsuGroupDelete('aa-1', {
				history,
				currentHistory: () => reread,
				matches,
				historyDelete: async (id) => {
					if (id === 'aa-2') throw new Error('down');
				},
				applyRemaining
			})
		).rejects.toThrow('down');
		expect(applyRemaining).toHaveBeenCalledWith([h('aa-2'), h('bb-9')], ['aa-1']);
	});
});

describe('executeKitsuGroupDelete — kept positions of a card without its match', () => {
	// Positions are keyed by the Kitsu id the play page had, and a play
	// stamps the row's show id → Kitsu id mapping. A card deleted before
	// its match resolved still has that mapping to forget by.
	test('forgets by the stamped mapping when the match never resolved', async () => {
		const history = [h('aa-1')];
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>().mockResolvedValue(undefined);
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const kitsuIdOf = vi.fn<NonNullable<ConfirmDeleteDeps['kitsuIdOf']>>(async (showId: string) =>
			showId === 'aa-1' ? 'k-9' : null
		);

		await deleteAndForget('aa-1', {
			history,
			matches: { 'aa-1': undefined },
			historyDelete,
			forgetPositions,
			kitsuIdOf
		});

		expect(forgetPositions).toHaveBeenCalledWith('k-9');
	});

	test('asks for no mapping when the match resolved', async () => {
		const kitsuIdOf = vi.fn<NonNullable<ConfirmDeleteDeps['kitsuIdOf']>>();
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1')],
			matches: { 'aa-1': m('k-1') },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf
		});
		expect(kitsuIdOf).not.toHaveBeenCalled();
		expect(forgetPositions).toHaveBeenCalledWith('k-1');
	});

	test('a mapping that cannot be read forgets nothing and fails nothing', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const result = await deleteAndForget('aa-1', {
			history: [h('aa-1')],
			matches: { 'aa-1': null },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: vi
				.fn<NonNullable<ConfirmDeleteDeps['kitsuIdOf']>>()
				.mockRejectedValue(new Error('down'))
		});
		expect(forgetPositions).not.toHaveBeenCalled();
		expect(result.removedIds).toEqual(['aa-1']);
	});
});

describe('executeKitsuGroupDelete — a show that still has a row', () => {
	// Positions belong to the show, and a surviving row of the same show
	// is still a Continue card whose resume point they are.
	test('an unresolved card forgets nothing while a resolved row of its show remains', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			matches: { 'aa-1': undefined, 'bb-1': m('k-9') },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'aa-1' ? 'k-9' : null)
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('a resolved card forgets nothing while an unresolved row maps to its show', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			matches: { 'aa-1': m('k-9'), 'bb-1': undefined },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'bb-1' ? 'k-9' : null)
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test("a remaining row of another show does not keep this show's positions", async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1'), h('cc-1')],
			matches: { 'aa-1': undefined, 'bb-1': m('k-2'), 'cc-1': undefined },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'aa-1' ? 'k-9' : id === 'cc-1' ? 'k-3' : null)
		});
		expect(forgetPositions).toHaveBeenCalledWith('k-9');
	});

	test("a remaining unresolved row with no stamped mapping keeps the removed show's positions", async () => {
		// No mapping is not a different show: the row may well be this
		// one's, so its show cannot be told.
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			matches: { 'aa-1': m('k-9'), 'bb-1': undefined },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: async () => null
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test("a remaining row whose show cannot be told keeps the removed show's positions", async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			matches: { 'aa-1': m('k-9'), 'bb-1': undefined },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			kitsuIdOf: async (id) => {
				if (id === 'bb-1') throw new Error('down');
				return null;
			}
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});
});

describe('executeKitsuGroupDelete — the show a row records', () => {
	// A row records the Kitsu id of the show played, and that id names
	// the row's show unless Kitsu answers it gone; then the row is the
	// entry it is shown as, else its stamped mapping. Positions are
	// keyed by the id the play page had, so a removed row's recorded id
	// is one of them, whatever became of the entry since.
	function rec(id: string, kitsuId: string): HistoryEntry {
		return { ...h(id), kitsu_id: kitsuId };
	}
	const deleteOk = () => vi.fn().mockResolvedValue(undefined);

	test('reads a removed row’s mapping before the delete takes it', async () => {
		// Removing a row deletes its show id → Kitsu id mapping with it,
		// so a read after the delete finds nothing.
		const mappings: Record<string, string> = { 'aa-1': 'k-9' };
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1')],
			matches: { 'aa-1': undefined },
			historyDelete: vi.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>(async (id: string) => {
				delete mappings[id];
			}),
			forgetPositions,
			kitsuIdOf: async (id) => mappings[id] ?? null
		});
		expect(forgetPositions).toHaveBeenCalledWith('k-9');
	});

	test('forgets a removed row’s recorded id though its card never resolved', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [rec('aa-1', 'k-5')],
			matches: { 'aa-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async () => null
		});
		expect(forgetPositions).toHaveBeenCalledWith('k-5');
	});

	test('forgets a gone recorded id and the entry the card was shown as', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [rec('aa-1', 'k-gone')],
			matches: { 'aa-1': m('k-6') },
			historyDelete: deleteOk(),
			forgetPositions
		});
		expect(forgetPositions.mock.calls.map(([k]) => k).sort()).toEqual(['k-6', 'k-gone']);
	});

	test('a remaining row is told by its recorded id, not a stale mapping', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), rec('bb-1', 'k-8')],
			matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'bb-1' ? 'k-7' : null),
			recordedGone: async () => false
		});
		expect(forgetPositions).toHaveBeenCalledWith('k-7');
	});

	test('a remaining row with a recorded id needs no mapping to be told', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), rec('bb-1', 'k-8')],
			matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async () => null,
			recordedGone: async () => false
		});
		expect(forgetPositions).toHaveBeenCalledWith('k-7');
	});

	test('a remaining row of the same show keeps its positions by the id it records', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [rec('aa-1', 'k-1'), rec('bb-1', 'k-1')],
			matches: { 'aa-1': m('k-1'), 'bb-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async () => null,
			recordedGone: async () => false
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('a remaining row whose recorded entry is gone is told by its mapping', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), rec('bb-1', 'k-gone')],
			matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'bb-1' ? 'k-7' : null),
			recordedGone: async (k) => k === 'k-gone'
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('a remaining row shown as another entry is that entry, without asking Kitsu', async () => {
		// The home page goes past a recorded id only when Kitsu answers
		// it gone, so a match other than the recorded id is the entry
		// the card shows.
		const recordedGone = vi.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>(async () => false);
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), rec('bb-1', 'k-gone')],
			matches: { 'aa-1': undefined, 'bb-1': m('k-7') },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'aa-1' ? 'k-7' : null),
			recordedGone
		});
		expect(forgetPositions).not.toHaveBeenCalled();
		expect(recordedGone).not.toHaveBeenCalled();
	});

	test('a remaining row whose recorded id cannot be judged keeps the removed show’s positions', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), rec('bb-1', 'k-8')],
			matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
			historyDelete: deleteOk(),
			forgetPositions,
			kitsuIdOf: async (id) => (id === 'bb-1' ? 'k-8' : null),
			recordedGone: vi
				.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>()
				.mockRejectedValue(new Error('down'))
		});
		expect(forgetPositions).not.toHaveBeenCalled();
	});
});

describe('executeKitsuGroupDelete — a slow Kitsu does not hold the removal', () => {
	// Telling an unresolved remaining row's show can take a Kitsu read,
	// and the card's removal must not wait on it: the delete settles
	// with the remaining history, and the positions follow.
	const never = () => new Promise<boolean>(() => {});
	const tick = () => new Promise((r) => setTimeout(r, 20));

	test('settles with the remaining history while a Kitsu read hangs', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const outcome = await Promise.race([
			executeKitsuGroupDelete('aa-1', {
				history: [h('aa-1'), { ...h('bb-1'), kitsu_id: 'k-8' }],
				matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
				historyDelete: vi
					.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
					.mockResolvedValue(undefined),
				forgetPositions,
				recordedGone: never
			}),
			tick().then(() => 'held' as const)
		]);
		expect(outcome).not.toBe('held');
		if (outcome !== 'held') expect(outcome.remainingHistory.map((e) => e.id)).toEqual(['bb-1']);
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('asks about every remaining row at once', async () => {
		const asked: string[] = [];
		const answers: Array<(gone: boolean) => void> = [];
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const result = await Promise.race([
			executeKitsuGroupDelete('aa-1', {
				history: [h('aa-1'), { ...h('bb-1'), kitsu_id: 'k-8' }, { ...h('cc-1'), kitsu_id: 'k-9' }],
				matches: { 'aa-1': m('k-7'), 'bb-1': undefined, 'cc-1': undefined },
				historyDelete: vi
					.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
					.mockResolvedValue(undefined),
				forgetPositions,
				recordedGone: (k) => {
					asked.push(k);
					return new Promise<boolean>((r) => answers.push(r));
				}
			}),
			tick().then(() => null)
		]);
		await tick();
		expect(asked.sort()).toEqual(['k-8', 'k-9']);
		for (const answer of answers) answer(false);
		await result?.forgetting;
		expect(forgetPositions).toHaveBeenCalledWith('k-7');
	});
});

describe('executeKitsuGroupDelete — forgetting that fails', () => {
	test('a forget that throws leaves the removal settled and fails nothing', async () => {
		const result = await executeKitsuGroupDelete('aa-1', {
			history: [h('aa-1')],
			matches: { 'aa-1': m('k-1') },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions: () => {
				throw new Error('storage refused');
			}
		});
		await expect(result.forgetting).resolves.toBeUndefined();
		expect(result.removedIds).toEqual(['aa-1']);
	});
});

// A session a Continue card opened keeps its positions for the card's
// row. The card's match may have been a guess a later load corrected,
// so the shows the card names now need not include the one those
// positions are under; the row still reaches them.
describe('executeKitsuGroupDelete — positions written for the removed rows', () => {
	test("forgets every removed row's positions once the rows are gone", async () => {
		const history = [h('aa-1'), h('aa-2'), h('aa-3')];
		const matches = { 'aa-1': m('k-1'), 'aa-2': m('k-1'), 'aa-3': m('k-2') };
		const order: string[] = [];
		const historyDelete = vi.fn<ConfirmDeleteDeps['historyDelete']>(async (id: string) => {
			order.push(`delete:${id}`);
		});
		const forgetRowPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetRowPositions']>>(
			(rows: string[]) => {
				order.push(`forget-rows:${rows.join(',')}`);
			}
		);

		await deleteAndForget('aa-1', { history, matches, historyDelete, forgetRowPositions });

		expect(order).toEqual(['delete:aa-1', 'delete:aa-2', 'forget-rows:aa-1,aa-2']);
	});

	test("forgets none of them while a remaining row's show cannot be told", async () => {
		// Untold, the remaining row may be a card of the show a removed
		// row's position is under — its play may have landed on that
		// row — so every position stays, as the show rule keeps them.
		const history = [h('aa-1'), h('aa-2')];
		const matches = { 'aa-1': m('k-1') };
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const forgetRowPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetRowPositions']>>();

		await deleteAndForget('aa-1', {
			history,
			matches,
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetPositions,
			forgetRowPositions
		});

		expect(forgetPositions).not.toHaveBeenCalled();
		expect(forgetRowPositions).not.toHaveBeenCalled();
	});

	test('a guess later corrected leaves no position behind', async () => {
		// The card was a guess of k-1 when it played, and is k-2 now; no
		// remaining row is a card of k-1.
		const s = memory();
		savePosition('k-1', 1, 600, 1420, s, 'aa-1');
		const history = [h('aa-1'), h('aa-2')];
		const matches = { 'aa-1': m('k-2'), 'aa-2': m('k-3') };

		await deleteAndForget('aa-1', {
			history,
			matches,
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetRowPositions: (rows, keep) => clearRowPositions(rows, s, keep)
		});

		expect(readPosition('k-1', 1, s)).toBeNull();
	});

	test('keeps a position whose show a remaining card is', async () => {
		// The guessed card's play landed on another provider show, whose
		// row is a card of the show played: its position is that card's.
		const s = memory();
		savePosition('k-1', 1, 600, 1420, s, 'aa-1');
		const history = [h('aa-1'), h('aa-9')];
		const matches = { 'aa-1': m('k-2'), 'aa-9': m('k-1') };

		await deleteAndForget('aa-1', {
			history,
			matches,
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			forgetRowPositions: (rows, keep) => clearRowPositions(rows, s, keep)
		});

		expect(readPosition('k-1', 1, s)).toBe(600);
	});

	test('a failed delete forgets nothing', async () => {
		const forgetRowPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetRowPositions']>>();

		await expect(
			executeKitsuGroupDelete('aa-1', {
				history: [h('aa-1')],
				matches: { 'aa-1': m('k-1') },
				historyDelete: vi
					.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
					.mockRejectedValue(new Error('down')),
				forgetRowPositions
			})
		).rejects.toThrow('down');
		expect(forgetRowPositions).not.toHaveBeenCalled();
	});
});

describe('executeKitsuGroupDelete — what the user plays after the removal', () => {
	// The cleanup waits on Kitsu to tell a remaining row's show, and the
	// user can open the removed show and play it meanwhile. What that
	// play keeps is the user's since the removal, not the removed row's.
	test('a point written while the cleanup waits outlives it; one kept before goes', async () => {
		const s = memory();
		savePosition('k-7', 1, 600, 1420, s, 'aa-1');
		savePosition('k-7', 3, 600, 1420, s);
		const answers: Array<(gone: boolean) => void> = [];
		const result = await executeKitsuGroupDelete('aa-1', {
			history: [h('aa-1'), { ...h('bb-1'), kitsu_id: 'k-8' }],
			matches: { 'aa-1': m('k-7'), 'bb-1': undefined },
			historyDelete: vi
				.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
				.mockResolvedValue(undefined),
			snapshotPositions,
			forgetPositions: (kitsuId, since) => clearShowPositions(kitsuId, s, since),
			forgetRowPositions: (rows, keep, since) => clearRowPositions(rows, s, keep, since),
			recordedGone: () => new Promise<boolean>((r) => answers.push(r))
		});
		savePosition('k-7', 1, 650, 1420, s, 'aa-1');
		savePosition('k-7', 2, 300, 1420, s);
		await new Promise((r) => setTimeout(r, 0));
		for (const answer of answers) answer(false);
		await result.forgetting;

		expect(readPosition('k-7', 1, s), 'rewritten since').toBe(650);
		expect(readPosition('k-7', 2, s), 'written since').toBe(300);
		expect(readPosition('k-7', 3, s), 'kept before').toBeNull();
	});
});

describe('remainingOf', () => {
	test('takes the delete off the rows as they stand when it lands', () => {
		// A row read again while the delete was out keeps what it read.
		const now = [
			{ id: 'a', ep_no: '12.5', title: 'A' },
			{ id: 'b', ep_no: '3', title: 'B' }
		];
		expect(remainingOf(now, ['b'])).toEqual([{ id: 'a', ep_no: '12.5', title: 'A' }]);
	});
});

describe('executeKitsuGroupDelete (rows read again while it is out)', () => {
	test('leaves the rows as they stand when the deletes land', async () => {
		// A Continue card's row is read again while the delete is out:
		// what the delete leaves keeps what the row read.
		let current: HistoryEntry[] = [
			{ id: 'a', ep_no: '24.5', title: 'A' },
			{ id: 'b', ep_no: '3', title: 'B' }
		];
		const result = await executeKitsuGroupDelete('b', {
			history: current,
			currentHistory: () => current,
			matches: {},
			historyDelete: async () => {
				current = [
					{ id: 'a', ep_no: '12.5', title: 'A' },
					{ id: 'b', ep_no: '3', title: 'B' }
				];
			}
		});
		expect(result.remainingHistory).toEqual([{ id: 'a', ep_no: '12.5', title: 'A' }]);
	});
});

describe('executeKitsuGroupDelete (applying what it leaves)', () => {
	test('applies the rows in the same turn it reads them', async () => {
		// Nothing may run between reading the strip and putting the rows
		// back: a row read again in between would be overwritten.
		const events: string[] = [];
		const current: HistoryEntry[] = [
			{ id: 'a', ep_no: '12.5', title: 'A' },
			{ id: 'b', ep_no: '3', title: 'B' }
		];
		await executeKitsuGroupDelete('b', {
			history: current,
			currentHistory: () => {
				events.push('read');
				queueMicrotask(() => events.push('tick'));
				return current;
			},
			applyRemaining: (rows) => events.push(`apply ${rows.map((r) => r.id).join(',')}`),
			matches: {},
			historyDelete: async () => {}
		});
		expect(events.slice(0, 2)).toEqual(['read', 'apply a']);
	});
});

describe("executeKitsuGroupDelete — the removed show's watches still being sent", () => {
	// A watch of the removed show tried again would find its resolution
	// rows gone with it, and tell the viewer it could not be saved: the
	// watches go with the card, whatever is kept of its positions.
	const deleted = () =>
		vi.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>().mockResolvedValue(undefined);

	test("are let go of once the rows are gone, while a remaining row's show cannot be told", async () => {
		const letGoWatches = vi.fn<NonNullable<ConfirmDeleteDeps['letGoWatches']>>();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			matches: { 'aa-1': m('k-9'), 'bb-1': undefined },
			historyDelete: deleted(),
			letGoWatches,
			kitsuIdOf: async (id) => {
				if (id === 'bb-1') throw new Error('down');
				return null;
			}
		});
		expect(letGoWatches.mock.calls).toEqual([['k-9']]);
	});

	test('are let go of while another row of the show remains', async () => {
		const letGoWatches = vi.fn<NonNullable<ConfirmDeleteDeps['letGoWatches']>>();
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const historyDelete = deleted();
		await deleteAndForget('aa-1', {
			history: [h('aa-1'), h('bb-1')],
			// The remaining row is not matched yet, so the delete's group
			// is the clicked row alone; its stamped mapping says it is a
			// card of the same show, whose positions therefore stay.
			matches: { 'aa-1': m('k-3'), 'bb-1': undefined },
			kitsuIdOf: async (id) => (id === 'bb-1' ? 'k-3' : null),
			historyDelete,
			forgetPositions,
			letGoWatches
		});
		expect(historyDelete.mock.calls).toEqual([['aa-1']]);
		expect(forgetPositions).not.toHaveBeenCalled();
		expect(letGoWatches.mock.calls).toEqual([['k-3']]);
	});

	test('are kept when the delete failed', async () => {
		const letGoWatches = vi.fn<NonNullable<ConfirmDeleteDeps['letGoWatches']>>();
		await expect(
			executeKitsuGroupDelete('aa-1', {
				history: [h('aa-1')],
				matches: { 'aa-1': m('k-1') },
				historyDelete: vi
					.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
					.mockRejectedValue(new Error('down')),
				letGoWatches
			})
		).rejects.toThrow('down');
		expect(letGoWatches).not.toHaveBeenCalled();
	});
});

// A remaining row whose show cannot be told (its Kitsu read failed)
// leaves the removed show's positions for this load. With a way to wait,
// the cleanup asks again quietly ($lib/account/quiet-save), and forgets
// them once it can tell: what was kept since the removal stays either
// way.
describe('executeKitsuGroupDelete — a remaining show told on a later try', () => {
	const gaps = [1, 1];
	const wait = {
		after: (ms: number, tick: () => void) => {
			const t = setTimeout(tick, ms);
			return () => clearTimeout(t);
		},
		now: () => Date.now(),
		gaps
	};
	const deps = (recordedGone: NonNullable<ConfirmDeleteDeps['recordedGone']>) => ({
		history: [h('aa-1'), { ...h('bb-1'), kitsu_id: 'k-2' }],
		matches: { 'aa-1': m('k-1'), 'bb-1': undefined },
		historyDelete: vi
			.fn<NonNullable<ConfirmDeleteDeps['historyDelete']>>()
			.mockResolvedValue(undefined),
		recordedGone,
		retryForgetting: wait
	});

	afterEach(() => {
		vi.restoreAllMocks();
		vi.useRealTimers();
	});

	test('forgets the removed show once the remaining row is told', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const recordedGone = vi
			.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValue(false);
		const result = await executeKitsuGroupDelete('aa-1', {
			...deps(recordedGone),
			forgetPositions
		});
		await vi.advanceTimersByTimeAsync(gaps[0] * 1000);
		await result.forgetting;
		expect(recordedGone).toHaveBeenCalledTimes(2);
		expect(forgetPositions).toHaveBeenCalledWith('k-1');
	});

	test('forgets nothing, and settles, when no try tells it', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const recordedGone = vi
			.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>()
			.mockRejectedValue(new TypeError('Failed to fetch'));
		const result = await executeKitsuGroupDelete('aa-1', {
			...deps(recordedGone),
			forgetPositions
		});
		await vi.advanceTimersByTimeAsync(10_000);
		await expect(result.forgetting).resolves.toBeUndefined();
		expect(recordedGone).toHaveBeenCalledTimes(gaps.length + 1);
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('asks once with no way to wait', async () => {
		const forgetPositions = vi.fn<NonNullable<ConfirmDeleteDeps['forgetPositions']>>();
		const recordedGone = vi
			.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValue(false);
		await deleteAndForget('aa-1', {
			...deps(recordedGone),
			retryForgetting: undefined,
			forgetPositions
		});
		expect(recordedGone).toHaveBeenCalledTimes(1);
		expect(forgetPositions).not.toHaveBeenCalled();
	});

	test('keeps a position written since the removal', async () => {
		vi.useFakeTimers();
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		vi.spyOn(console, 'info').mockImplementation(() => {});
		const storage = memory();
		savePosition('k-1', 2, 300, 1440, storage);
		savePosition('k-1', 3, 400, 1440, storage);
		const recordedGone = vi
			.fn<NonNullable<ConfirmDeleteDeps['recordedGone']>>()
			.mockRejectedValueOnce(new TypeError('Failed to fetch'))
			.mockResolvedValue(false);
		const result = await executeKitsuGroupDelete('aa-1', {
			...deps(recordedGone),
			snapshotPositions,
			forgetPositions: (kitsuId, since) => clearShowPositions(kitsuId, storage, since)
		});
		// The viewer plays the show again while the cleanup waits.
		savePosition('k-1', 3, 500, 1440, storage);
		await vi.advanceTimersByTimeAsync(gaps[0] * 1000);
		await result.forgetting;
		expect(readPosition('k-1', 2, storage)).toBeNull();
		expect(readPosition('k-1', 3, storage)).toBe(500);
	});
});
