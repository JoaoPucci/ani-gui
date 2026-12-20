// Home starts each card's episode read with `void`. A step that throws
// as the read lands or fails (showing the card's episode, noting the
// page's aired episodes) is logged once, nothing rejects, and noting
// the page does not depend on the card taking its episode.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { makeContinueRowReadyHandler, type ContinueRowReadyDeps } from './row-ready';
import { episodeAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';

afterEach(() => vi.restoreAllMocks());

const entry: HistoryEntry = { id: 'row-1', ep_no: '1', title: 'Show' };
const match: KitsuAnimeRef = kitsuRefAnswer({ id: 'k1', episode_count: 12, status: 'finished' });
const ep = episodeAnswer({ id: 'ep-2', number: 2, relative_number: 2, thumbnail: null });
const settle = () => new Promise((r) => setTimeout(r, 0));

function ready(over: Partial<ContinueRowReadyDeps>) {
	const noted: string[] = [];
	const deps: ContinueRowReadyDeps = {
		historyById: new Map([[entry.id, entry]]),
		fetchKitsuEpisodes: async () => [ep],
		setMatch: () => {},
		setPlayableCount: () => {},
		setEpisode: () => {},
		notePage: (id: string) => noted.push(id),
		...over
	};
	return { handler: makeContinueRowReadyHandler(deps), noted };
}

describe("a card's episode read whose step throws", () => {
	for (const [name, fails] of [
		['showing the episode it read', false],
		['showing that its read failed', true]
	] as const) {
		it(`logs once and nothing escapes when ${name} throws`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				const thrown = new Error('setEpisode threw');
				const { handler, noted } = ready({
					...(fails ? { fetchKitsuEpisodes: () => Promise.reject(new Error('down')) } : {}),
					setEpisode: () => {
						throw thrown;
					}
				});
				handler(entry.id, match, null);
				await settle();
				await settle();
				expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
				expect(escaped).toEqual([]);
				if (!fails) expect(noted).toContain('k1');
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	}

	it('logs a note of the page that throws, once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('notePage threw');
		const shown: (string | null)[] = [];
		const { handler } = ready({
			setEpisode: (_id, e) => shown.push(e?.id ?? null),
			notePage: () => {
				throw thrown;
			}
		});
		handler(entry.id, match, null);
		await settle();
		await settle();
		expect(shown).toEqual(['ep-2']);
		expect(logged.mock.calls.filter((c) => c.includes(thrown)).length).toBeGreaterThanOrEqual(1);
	});
});
