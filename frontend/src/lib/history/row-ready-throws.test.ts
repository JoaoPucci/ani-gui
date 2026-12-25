// Home starts each card's episode read with `void`. A step that throws
// as the read lands or fails (showing the card's episode, noting the
// page's aired episodes) is logged once, nothing rejects, and noting
// the page does not depend on the card taking its episode.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import { makeContinueRowReadyHandler, type ContinueRowReadyDeps } from './row-ready';
import { episodeAnswer, kitsuRefAnswer } from '$lib/testing/wire-answers';
import { askFakeSteps } from '../../test/steps-fake';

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
		steps: askFakeSteps,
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
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
	});

	it("logs a note of the floor's page that throws, once, and does not read that page again", async () => {
		// Watched 20 of the 20 out: the card offers 20 from page 1, and
		// page 2 is read for whether 21 is dated as out. Noting page 2
		// throws: the read itself answered, so a retarget does not ask it
		// again.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('noting the floor threw');
		const twenty = episodeAnswer({ id: 'ep-20', number: 20, relative_number: 20, thumbnail: null });
		const next = episodeAnswer({ id: 'ep-21', number: 21, relative_number: 21, thumbnail: null });
		const at20: HistoryEntry = { id: 'row-1', ep_no: '20', title: 'Show' };
		const show: KitsuAnimeRef = kitsuRefAnswer({ id: 'k1', episode_count: 24, status: 'current' });
		const pages: number[] = [];
		const shown: (string | null)[] = [];
		const { handler } = ready({
			historyById: new Map([[at20.id, at20]]),
			airingFor: () => ({ aired: 20, next_episode: 21, next_airing_at: null, upcoming: [] }),
			fetchKitsuEpisodes: async (_id, page) => {
				pages.push(page);
				return page === 2 ? [next] : [twenty];
			},
			setEpisode: (_id, e) => shown.push(e?.id ?? null),
			notePage: (_id, eps) => {
				if (eps.includes(next)) throw thrown;
			}
		});
		handler(at20.id, show, null);
		await settle();
		await settle();
		expect(shown).toEqual(['ep-20']);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		handler.retarget(at20.id, show, null);
		await settle();
		expect(pages.sort()).toEqual([1, 2]);
	});
});
