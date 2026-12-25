// The show page's link session: the offer it makes on arrival, the
// picker and the link, against fake app dependencies.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rememberAudio, storedAudio } from '$lib/play/audio-choice';
import type { HistoryEntry, KitsuAnimeRef, ReadOptions } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { LinkSession, type LinkNotice, type LinkSessionDeps } from './link-session.svelte';
import { notePlayed, __resetGuessPlaysForTests } from './guess-plays';
import { ruleDeps } from '../../test/link-rules-fake';
import { listBody } from './link-dialog-state';
import type { Steps, StepsAsk } from '$lib/availability/steps';

function ref(id: string, over: Partial<KitsuAnimeRef> = {}): KitsuAnimeRef {
	return {
		id,
		canonical_title: `Show ${id}`,
		titles: {},
		abbreviated_titles: [],
		slug: null,
		synopsis: null,
		start_date: null,
		end_date: null,
		episode_count: null,
		average_rating: null,
		subtype: 'TV',
		status: 'finished',
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null,
		...over
	};
}

const CARD: HistoryEntry = {
	id: 'listing:gintama-season-4-1381',
	title: 'Gintama Season 4',
	ep_no: '3'
};
const GUESS = '10083';
const RIGHT = ref('9969', { canonical_title: 'Gintama', episode_count: 51 });

interface Fake {
	deps: LinkSessionDeps;
	/** Kitsu's search, as the backend's candidates run it. */
	search: (query: string, opts?: ReadOptions) => Promise<KitsuAnimeRef[]>;
	/** The path the app is on. */
	path: string;
	notices: LinkNotice[];
	pages: [string, string | null][];
	refreshed: number;
	rows: HistoryEntry[];
}

function fake(
	over: Partial<LinkSessionDeps> = {},
	search: Fake['search'] = async (q) => (q === 'gintama' ? [RIGHT] : [ref(GUESS)])
): Fake {
	const f = { notices: [], pages: [], refreshed: 0, rows: [CARD] } as unknown as Fake;
	f.path = `/anime/${GUESS}`;
	f.search = search;
	f.deps = {
		...ruleDeps((q, opts) => f.search(q, opts)),
		history: async () => f.rows,
		resolve: async (e) =>
			e.kitsu_id
				? { match: ref(e.kitsu_id), trusted: true }
				: { match: ref(GUESS), trusted: false },
		link: async (_card, rows, kitsuId) => {
			f.rows = f.rows.map((r) => (rows.includes(r.id) ? { ...r, kitsu_id: kitsuId } : r));
			return {
				kitsu_id: kitsuId,
				linked: rows.map((row) => ({ row, previous: null, ep_no: '3', watched_at: null }))
			};
		},
		notify: (n) => f.notices.push(n),
		showPage: (id, row) => {
			f.pages.push([id, row]);
			f.path = `/anime/${id}`;
		},
		here: () => f.path,
		refresh: () => f.refreshed++,
		...over
	};
	return f;
}

// Every case starts with no guessed play noted in the run.
beforeEach(() => __resetGuessPlaysForTests());

describe('the episode the picker names', () => {
	it('is the one the surface it opened from shows for the card', async () => {
		const s = new LinkSession(fake().deps);
		await s.arrive(CARD.id, GUESS);
		await s.start(7);
		expect(s.episode).toBe('7');
	});

	it("names the video the card's episode starts, as the surface reads it for the show", async () => {
		const asked: [string, number][] = [];
		const unitLast = (kitsuId: string, episode: number) => {
			asked.push([kitsuId, episode]);
			return episode === 7 ? 8 : null;
		};
		const s = new LinkSession(fake({ unitLast }).deps);
		await s.arrive(CARD.id, GUESS);
		await s.start(7);
		expect(s.unit).toEqual({ range: '7–8', last: 8 });
		expect(asked.at(-1)).toEqual([GUESS, 7]);
		// The episode a Continue click plays, when the surface names none.
		await s.start();
		expect(s.unit).toEqual({ range: null, last: null });
		expect(asked.at(-1)).toEqual([GUESS, 4]);
	});

	it('names no video of several on a surface that reads none', async () => {
		const s = new LinkSession(fake().deps);
		await s.arrive(CARD.id, GUESS);
		await s.start(7);
		expect(s.unit).toEqual({ range: null, last: null });
	});

	it('is the episode a Continue click plays when the surface names none', async () => {
		const s = new LinkSession(fake().deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		expect(s.episode).toBe('4');
	});

	it("is the row's own episode again when it was left part-way, as a Continue click opens it", async () => {
		const asked: [string, number][] = [];
		const leftPartWay = (kitsuId: string, episode: number) => {
			asked.push([kitsuId, episode]);
			return kitsuId === GUESS && episode === 3;
		};
		const s = new LinkSession(fake({ leftPartWay }).deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		expect(s.episode).toBe('3');
		// Asked of the row's own episode of the show it is guessed as.
		expect(asked).toContainEqual([GUESS, 3]);
	});

	it('measures the candidates against the episode left part-way', async () => {
		const asked: number[] = [];
		const f = fake({ leftPartWay: (kitsuId, episode) => kitsuId === GUESS && episode === 3 });
		const candidates = f.deps.candidates;
		f.deps.candidates = (r, opts) => {
			asked.push(r.episode);
			return candidates(r, opts);
		};
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		expect(asked).toEqual([3, 3]);
	});

	it('is asked again as the picker opens, in the audio the surface plays then', async () => {
		// The page's audio can change after its arrival (its settings read
		// late, or the viewer's choice): the picker names where the row's
		// Continue goes in the audio as it opens.
		let mode = 'sub';
		const steps = vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map((a) => ({
					resume: { episode: a.mode === 'dub' ? 11 : 9 },
					download: { from: 1, to: 12 }
				}))
		);
		const s = new LinkSession(fake({ steps, stepsAs: () => ({ mode }) }).deps);
		await s.arrive(CARD.id, GUESS);
		expect(s.episode).toBe('9');
		mode = 'dub';
		await s.start();
		await vi.waitFor(() => expect(s.episode).toBe('11'));
		expect(steps.mock.calls.at(-1)![0]).toEqual([
			{ cap: null, last_watched: 3, left_part_way: false, kitsu_id: GUESS, mode: 'dub' }
		]);
	});

	it('opens only once the episode it names is answered, and asks nothing again for an unchanged ask', async () => {
		let mode = 'sub';
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
			if (asks.some((a) => a.mode === 'dub')) await held;
			return asks.map((a) => ({
				resume: { episode: a.mode === 'dub' ? 11 : 9 },
				download: { from: 1, to: 12 }
			}));
		});
		const s = new LinkSession(fake({ steps, stepsAs: () => ({ mode }) }).deps);
		await s.arrive(CARD.id, GUESS);
		// The same audio as the arrival's: nothing is asked again.
		await s.start();
		expect(s.episode).toBe('9');
		expect(steps).toHaveBeenCalledTimes(1);
		s.cancel();
		// Another: the picker is not drawn naming no episode while the
		// answer is out.
		mode = 'dub';
		const opening = s.start();
		await Promise.resolve();
		await Promise.resolve();
		expect(s.open).toBe(false);
		release();
		await opening;
		expect(s.open).toBe(true);
		expect(s.episode).toBe('11');
	});

	it('waits for the answer asked again after a failed one before it opens', async () => {
		let fail = true;
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
			if (fail) throw new Error('sidecar gone');
			await held;
			return asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 12 } }));
		});
		const s = new LinkSession(fake({ steps }).deps);
		await s.arrive(CARD.id, GUESS);
		expect(s.episode).toBe('');
		fail = false;
		const opening = s.start();
		await Promise.resolve();
		await Promise.resolve();
		expect(s.open).toBe(false);
		release();
		await opening;
		expect(s.open).toBe(true);
		expect(s.episode).toBe('9');
	});

	it('leaves an opening still waiting to the one made after it', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let mode = 'sub';
		const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
			if (asks.some((a) => a.mode === 'dub')) await held;
			return asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 12 } }));
		});
		const f = fake({ steps, stepsAs: () => ({ mode }) });
		const candidates = vi.spyOn(f.deps, 'candidates');
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		mode = 'dub';
		// The first opening names none and waits; the second names 7.
		const first = s.start();
		await s.start(7);
		expect(s.episode).toBe('7');
		const loads = candidates.mock.calls.length;
		release();
		await first;
		expect(s.episode).toBe('7');
		// Nor are its candidates read again.
		expect(candidates.mock.calls.length).toBe(loads);
	});

	it('opens nothing for an offer a link took away while it waited', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let mode = 'sub';
		const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
			if (asks.some((a) => a.mode === 'dub')) await held;
			return asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 12 } }));
		});
		const s = new LinkSession(fake({ steps, stepsAs: () => ({ mode }) }).deps);
		await s.arrive(CARD.id, GUESS);
		mode = 'dub';
		const opening = s.start();
		// A link landing on this surface takes the offer away
		// ($lib/history/link-answer).
		s.offer = null;
		release();
		await opening;
		expect(s.open).toBe(false);
	});

	it('opens nothing for an offer a later arrival replaced while it waited', async () => {
		let release: () => void = () => {};
		const held = new Promise<void>((r) => (release = r));
		let mode = 'sub';
		const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
			if (asks.some((a) => a.mode === 'dub')) await held;
			return asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 12 } }));
		});
		const s = new LinkSession(fake({ steps, stepsAs: () => ({ mode }) }).deps);
		await s.arrive(CARD.id, GUESS);
		mode = 'dub';
		const opening = s.start();
		const arriving = s.arrive(null, '999');
		release();
		await opening;
		await arriving;
		expect(s.open).toBe(false);
	});

	describe('to the press that waits for it', () => {
		// The surface shows its control busy from the press until `opened`.
		type Start = (episode?: number | null, opened?: () => void) => Promise<void>;
		/** A session on the guessed card's page, whose next opening waits
		 *  until `release`. */
		async function waiting(over: Partial<LinkSessionDeps> = {}) {
			let release: () => void = () => {};
			const held = new Promise<void>((r) => (release = r));
			let mode = 'sub';
			const steps = vi.fn(async (asks: StepsAsk[]): Promise<Steps[]> => {
				if (asks.some((a) => a.mode === 'dub')) await held;
				return asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 12 } }));
			});
			const s = new LinkSession(fake({ steps, stepsAs: () => ({ mode }), ...over }).deps);
			await s.arrive(CARD.id, GUESS);
			mode = 'dub';
			const start: Start = s.start.bind(s);
			return { s, start, release };
		}

		it('says it is open as it opens, its candidates still on their way', async () => {
			const { s, start, release } = await waiting({ candidates: () => new Promise(() => {}) });
			const opened = vi.fn(() => expect(s.open).toBe(true));
			void start(undefined, opened);
			await Promise.resolve();
			expect(opened).not.toHaveBeenCalled();
			release();
			await vi.waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
			expect(s.candidates).toBeNull();
		});

		it('says so when the opening is given up, or there is nothing to open', async () => {
			const { s, start, release } = await waiting();
			const opened = vi.fn();
			const opening = start(undefined, opened);
			s.offer = null;
			release();
			await opening;
			expect(s.open).toBe(false);
			expect(opened).toHaveBeenCalledTimes(1);
			await start(undefined, opened);
			expect(opened).toHaveBeenCalledTimes(2);
		});
	});

	it("is the backend's answer for the row's Continue, asked with the guessed show and its count", async () => {
		const steps = vi.fn(
			async (asks: StepsAsk[]): Promise<Steps[]> =>
				asks.map(() => ({ resume: { episode: 9 }, download: { from: 1, to: 10 } }))
		);
		const s = new LinkSession(fake({ steps }).deps);
		await s.arrive(CARD.id, GUESS);
		expect(s.episode).toBe('9');
		expect(steps.mock.calls[0][0]).toEqual([
			{ cap: null, last_watched: 3, left_part_way: false, kitsu_id: GUESS }
		]);
	});

	it("ends the question about the row's Continue with the session's reads", async () => {
		const signals: (AbortSignal | undefined)[] = [];
		const steps = vi.fn(
			(_asks: StepsAsk[], opts?: { signal?: AbortSignal }) =>
				new Promise<Steps[]>(() => signals.push(opts?.signal))
		);
		const s = new LinkSession(fake({ steps }).deps);
		void s.arrive(CARD.id, GUESS);
		await vi.waitFor(() => expect(signals).toHaveLength(1));
		expect(signals[0]?.aborted).toBe(false);
		s.endReads();
		expect(signals[0]?.aborted).toBe(true);
	});

	it('names no episode when the backend cannot be asked, in words that need none, and reads no candidates', async () => {
		const f = fake({ steps: () => Promise.reject(new Error('sidecar gone')) });
		const candidates = vi.spyOn(f.deps, 'candidates');
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		expect(s.episode).toBe('');
		await s.start();
		// The picker's words, as the show page draws them: no "at episode"
		// left with nothing after it.
		expect(
			listBody({ playing: false, episode: s.episode, savedTitle: CARD.title, current: null })
		).toBe(m.detail_link_dialog_body_no_episode({ title: CARD.title }));
		expect(candidates).not.toHaveBeenCalled();
		expect(s.failed).toBe(true);
	});

	it('names none when the surface could not name it, asking nothing and reading no candidates', async () => {
		// The show page whose Play's question failed opens the picker with
		// null: no episode, a list that says it could not load, and a
		// typed search that fails too.
		const f = fake();
		const steps = vi.spyOn(f.deps, 'steps');
		const candidates = vi.spyOn(f.deps, 'candidates');
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const askedOnArrival = steps.mock.calls.length;
		await s.start(null);
		expect(s.open).toBe(true);
		expect(s.episode).toBe('');
		expect(s.unit).toEqual({ range: null, last: null });
		expect(steps.mock.calls.length).toBe(askedOnArrival);
		expect(candidates).not.toHaveBeenCalled();
		expect(s.candidates).toEqual([]);
		expect(s.failed).toBe(true);
		await s.search('gintama');
		expect(s.failed).toBe(true);
		expect(s.candidates).toEqual([]);
		// Opened again with an episode named, it names that one.
		await s.start(4);
		expect(s.episode).toBe('4');
		expect(s.failed).toBe(false);
	});

	it('is the one the backend measures the candidates against', async () => {
		const asked: number[] = [];
		const f = fake();
		const candidates = f.deps.candidates;
		f.deps.candidates = (r, opts) => {
			asked.push(r.episode);
			return candidates(r, opts);
		};
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start(52);
		await s.search('gintama');
		s.choose(s.candidates![0]);
		expect(s.warnings).toContain('episode');
		await s.start(51);
		await s.search('gintama');
		s.choose(s.candidates![0]);
		expect(s.warnings).not.toContain('episode');
		expect(asked).toEqual([52, 52, 51, 51]);
	});
});

describe('LinkSession', () => {
	it('offers the link on the page a guessed card opened, and only there', async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		expect(s.offer?.entry.id).toBe(CARD.id);
		// The episode a Continue click plays next, as the card shows it:
		// the row is at episode 3.
		expect(s.episode).toBe('4');
		await s.arrive(null, GUESS);
		expect(s.offer).toBeNull();
	});

	it('keeps only the latest arrival’s offer', async () => {
		let release!: () => void;
		const slow = new Promise<void>((r) => (release = r));
		const f = fake();
		const history = f.deps.history;
		let first = true;
		f.deps.history = async () => {
			if (first) {
				first = false;
				await slow;
			}
			return history();
		};
		const s = new LinkSession(f.deps);
		const stale = s.arrive(CARD.id, GUESS);
		await s.arrive(null, '1');
		release();
		await stale;
		expect(s.offer).toBeNull();
	});

	it('opens on the candidates, searches, and warns about the chosen show', async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		expect(s.open).toBe(true);
		expect(s.candidates?.[0]).toEqual({ ref: ref(GUESS), current: true, warnings: ['season'] });
		await s.search('gintama');
		expect(s.candidates?.map((c) => c.ref.id)).toEqual([RIGHT.id]);
		s.choose(s.candidates![0]);
		expect(s.warnings).toEqual(['season']);
		s.choose(null);
		expect(s.chosen).toBeNull();
		s.cancel();
		expect(s.open).toBe(false);
	});

	it('says a failed search failed', async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		f.search = async () => Promise.reject(new Error('down'));
		await s.search('gintama');
		expect(s.candidates).toEqual([]);
		expect(s.failed).toBe(true);
	});

	it('says the opening candidates could not be read, and a typed search can try again', async () => {
		const f = fake();
		const candidates = f.deps.candidates;
		f.deps.candidates = async () => Promise.reject(new Error('down'));
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		expect(s.candidates?.map((c) => [c.ref.id, c.current])).toEqual([[GUESS, true]]);
		expect(s.failed).toBe(true);
		f.deps.candidates = candidates;
		await s.search('gintama');
		expect(s.failed).toBe(false);
		expect(s.candidates?.map((c) => c.ref.id)).toEqual([RIGHT.id]);
	});

	it('says nothing and goes nowhere when a correction asked later saved first', async () => {
		const f = fake({
			link: async (_card, _rows, kitsuId) => ({ kitsu_id: kitsuId, linked: [], overtaken: true })
		});
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		expect(await s.confirm()).toBe(false);
		expect(f.notices).toEqual([]);
		expect(f.pages).toEqual([]);
		expect(s.open).toBe(false);
		expect(s.error).toBeNull();
		// The page reads the line again, as the later answer left it.
		expect(f.refreshed).toBe(1);
	});

	it('answers an overtaken link as unsaved when reading the line again throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('boom');
		const f = fake({
			link: async (_card, _rows, kitsuId) => ({ kitsu_id: kitsuId, linked: [], overtaken: true }),
			refresh: () => {
				throw boom;
			}
		});
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		try {
			await expect(s.confirm()).resolves.toBe(false);
			expect(f.notices).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
		} finally {
			logged.mockRestore();
		}
	});

	it('links to another show and goes there', async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		await s.confirm();

		expect(f.rows[0].kitsu_id).toBe(RIGHT.id);
		expect(s.open).toBe(false);
		expect(s.offer).toBeNull();
		expect(f.pages).toEqual([[RIGHT.id, null]]);
	});

	it('answers a saved link as saved when saying so throws, logged once', async () => {
		// The page holds no promise of the link: a step after the save that
		// throws must not reject, nor report as failed a link that saved.
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('boom');
		const f = fake({
			notify: () => {
				throw boom;
			}
		});
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		try {
			await expect(s.confirm()).resolves.toBe(true);
			expect(f.rows[0].kitsu_id).toBe(RIGHT.id);
			expect(s.error).toBeNull();
			expect(s.busy).toBe(false);
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		} finally {
			logged.mockRestore();
		}
	});

	it('answers a failed link as failed when saying so throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const boom = new Error('boom');
		let reads = 0;
		const f = fake({
			link: async () => Promise.reject(new Error('down')),
			here: () => {
				reads += 1;
				if (reads > 1) throw boom;
				return f.path;
			}
		});
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		s.choose(s.candidates![0]);
		try {
			await expect(s.confirm()).resolves.toBe(false);
			expect(s.busy).toBe(false);
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		} finally {
			logged.mockRestore();
		}
	});

	it("offers to change again a row the user named a show for, recording the page's show", async () => {
		const f = fake();
		f.rows = [{ ...CARD, kitsu_id: RIGHT.id, named: true }];
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, RIGHT.id);
		expect(s.offer?.entry.id).toBe(CARD.id);
		expect(s.offer?.current.id).toBe(RIGHT.id);
		expect(s.offer?.saved).toBe(RIGHT.id);
		// One the app recorded from a play, with no naming, is not offered
		// again. The page a guessed card's player went up to asks about it
		// as the guess its card was clicked as, saving nothing yet — while
		// that guessed play stands in this run ($lib/history/guess-plays).
		f.rows = [{ ...CARD, kitsu_id: RIGHT.id }];
		await s.arrive(CARD.id, RIGHT.id);
		expect(s.offer).toBeNull();
		notePlayed({ guess_row: CARD.id, guess_id: RIGHT.id });
		await s.arrive(CARD.id, RIGHT.id);
		expect(s.offer?.saved).toBeUndefined();
		expect(s.offer?.current.id).toBe(RIGHT.id);
	});

	it('says the show was saved in a plain notice, with no Undo', async () => {
		// Maintainer's decision: the answer is "is this my show or not",
		// recorded once given; the ⋯ "Not this show…" changes it again.
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(f.notices).toEqual([
			{ kind: 'success', message: m.detail_link_done_toast({ title: 'Gintama' }) }
		]);
	});

	it('linking to the page’s own show refreshes the page in place', async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(f.refreshed).toBe(1);
		// Opened again without the card's row, so the line's room goes.
		expect(f.pages).toEqual([[GUESS, null]]);
	});

	it('keeps the picker open with the reason when Kitsu says the show is gone', async () => {
		const f = fake({
			link: async () => Promise.reject({ kind: 'upstream', status: 404 })
		});
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(s.open).toBe(true);
		expect(s.error).toBe(m.detail_link_failed_gone());
		expect(s.busy).toBe(false);
		f.deps.link = async () => Promise.reject(new Error('network'));
		await s.confirm();
		expect(s.error).toBe(m.detail_link_failed());
	});

	it('does nothing to start or confirm without an offer or a choice', async () => {
		const link = vi.fn();
		const f = fake({ link });
		const s = new LinkSession(f.deps);
		await s.start();
		expect(s.open).toBe(false);
		await s.search('x');
		expect(s.candidates).toBeNull();
		await s.arrive(CARD.id, GUESS);
		await s.confirm();
		expect(link).not.toHaveBeenCalled();
	});

	it('settles an arrival with no offer, so the page can let the line go', async () => {
		const f = fake();
		f.rows = [{ ...CARD, kitsu_id: RIGHT.id }];
		const s = new LinkSession(f.deps);
		const arriving = s.arrive(CARD.id, GUESS);
		expect(s.settled).toBe(false);
		await arriving;
		expect(s.settled).toBe(true);
		expect(s.offer).toBeNull();
	});

	it('works out the card’s rows when the picker opens, and links those', async () => {
		const HIDDEN: HistoryEntry = {
			id: 'gintama-season-4-77',
			title: 'Gintama Season 4',
			ep_no: '1'
		};
		const link = vi.fn(fake().deps.link);
		const f = fake({ link });
		f.rows = [CARD, HIDDEN];
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await vi.waitFor(() => expect(s.group).toEqual([CARD.id, HIDDEN.id]));
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(link).toHaveBeenCalledWith(CARD.id, [CARD.id, HIDDEN.id], GUESS);
	});

	it('keeps the latest search’s answer, whatever lands last', async () => {
		const gates: Record<string, () => void> = {};
		const f = fake(
			{},
			(q) =>
				new Promise((resolve) => {
					gates[q] = () => resolve([ref(q === 'second' ? '2' : q === 'first' ? '1' : GUESS)]);
				})
		);
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const opening = s.start();
		const first = s.search('first');
		const second = s.search('second');
		gates['second']();
		await second;
		gates['first']();
		await first;
		gates['Gintama Season 4']();
		gates['gintama season 4']?.();
		await opening;
		expect(s.candidates?.map((c) => c.ref.id)).toEqual(['2']);
	});

	it('takes the card’s row alone when the history cannot be read on opening', async () => {
		const link = vi.fn(fake().deps.link);
		const f = fake({ link });
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const history = f.deps.history;
		f.deps.history = async () => Promise.reject(new Error('down'));
		await s.start();
		await vi.waitFor(() => expect(s.group).toEqual([CARD.id]));
		f.deps.history = history;
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(link).toHaveBeenCalledWith(CARD.id, [CARD.id], GUESS);
	});

	it('names the card on a link even when no row of its listing is left', async () => {
		const link = vi.fn(fake().deps.link);
		const f = fake({ link, group: async () => [] });
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await vi.waitFor(() => expect(s.group).toEqual([]));
		s.choose(s.candidates![0]);
		await s.confirm();
		expect(link).toHaveBeenCalledWith(CARD.id, [], GUESS);
	});

	it('keeps the latest opening’s rows, whatever lands last', async () => {
		const HIDDEN: HistoryEntry = {
			id: 'gintama-season-4-77',
			title: 'Gintama Season 4',
			ep_no: '1'
		};
		const f = fake();
		f.rows = [CARD, HIDDEN];
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		// The first opening's read of the history is slow, and by the time
		// it lands it no longer holds the hidden row.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const history = f.deps.history;
		let slowNext = true;
		f.deps.history = async () => {
			if (slowNext) {
				slowNext = false;
				await held;
				return [CARD];
			}
			return history();
		};
		const firstOpen = s.start();
		s.cancel();
		await s.start();
		await vi.waitFor(() => expect(s.group).toEqual([CARD.id, HIDDEN.id]));
		release();
		await firstOpen;
		await new Promise((r) => setTimeout(r, 0));
		expect(s.group).toEqual([CARD.id, HIDDEN.id]);
	});

	it('leaves the user where they went while the link was out, and keeps the link', async () => {
		for (const pick of ['gintama', null] as const) {
			let release!: () => void;
			const held = new Promise<void>((r) => (release = r));
			const f = fake();
			const link = f.deps.link;
			f.deps.link = async (card, rows, kitsuId) => {
				await held;
				return link(card, rows, kitsuId);
			};
			const s = new LinkSession(f.deps);
			await s.arrive(CARD.id, GUESS);
			await s.start();
			// Another show, or the page's own, which would refresh it.
			if (pick) await s.search(pick);
			s.choose(s.candidates![0]);
			const confirming = s.confirm();
			f.path = '/';
			release();
			expect(await confirming).toBe(true);
			expect(f.rows[0].kitsu_id).toBe(pick ? RIGHT.id : GUESS);
			expect(f.pages).toEqual([]);
			expect(f.refreshed).toBe(0);
			// The saved link still says so.
			expect(f.notices[0].message).toBe(
				m.detail_link_done_toast({ title: pick ? 'Gintama' : s.chosen!.ref.canonical_title })
			);
		}
	});

	it('leaves a later arrival on the same page as it is when an earlier link lands', async () => {
		// The page component stays across a move to the same show from
		// another card: the earlier link is saved, but neither closes the
		// new arrival's offer nor takes the user away from it.
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const other: HistoryEntry = { ...CARD, id: 'listing:other-1' };
		const f = fake();
		f.rows = [CARD, other];
		const link = f.deps.link;
		f.deps.link = async (card, rows, kitsuId) => {
			await held;
			return link(card, rows, kitsuId);
		};
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		const confirming = s.confirm();
		await s.arrive(other.id, GUESS);
		release();
		expect(await confirming).toBe(true);
		expect(f.rows[0].kitsu_id).toBe(RIGHT.id);
		expect(s.offer?.entry.id).toBe(other.id);
		expect(f.pages).toEqual([]);
		expect(f.notices[0].message).toBe(m.detail_link_done_toast({ title: 'Gintama' }));
		// Still on the page, whose history the link changed: it reads it
		// again.
		expect(f.refreshed).toBe(1);
	});

	it('says a link that failed after a later arrival in a notice, not in the new picker', async () => {
		let release!: () => void;
		const held = new Promise<void>((r) => (release = r));
		const other: HistoryEntry = { ...CARD, id: 'listing:other-1' };
		const f = fake();
		f.rows = [CARD, other];
		f.deps.link = async () => {
			await held;
			throw new Error('down');
		};
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		s.choose(s.candidates![0]);
		const confirming = s.confirm();
		await s.arrive(other.id, GUESS);
		await s.start();
		release();
		expect(await confirming).toBe(false);
		expect(s.error).toBeNull();
		expect(f.notices).toEqual([{ kind: 'error', message: m.detail_link_failed() }]);
	});
});

// The viewer corrects the show: a picked show with no Sub or Dub of its
// own takes the one the viewer was watching in, so it plays in it.
describe('the audio a correction carries', () => {
	const RIGHT_ID = RIGHT.id;
	let store: Map<string, string>;
	let refuse = false;
	beforeEach(() => {
		store = new Map();
		refuse = false;
		(globalThis as { localStorage?: unknown }).localStorage = {
			getItem: (k: string) => store.get(k) ?? null,
			setItem: (k: string, v: string) => {
				if (refuse) throw new Error('quota');
				store.set(k, v);
			}
		};
	});
	afterEach(() => {
		delete (globalThis as { localStorage?: unknown }).localStorage;
	});

	async function pick(audio: 'sub' | 'dub' | null, link?: LinkSessionDeps['link']) {
		const f = fake();
		const asked: string[] = [];
		f.deps.audioInForce = (shown) => {
			asked.push(shown);
			return audio;
		};
		if (link) f.deps.link = link;
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		await s.search('gintama');
		s.choose(s.candidates![0]);
		const saved = await s.confirm();
		return { f, s, asked, saved };
	}

	it('is saved as the picked show’s own when it has none, the shown show’s audio asked', async () => {
		const { asked } = await pick('dub');
		expect(storedAudio(RIGHT_ID)).toBe('dub');
		expect(asked).toEqual([GUESS]);
	});

	it('leaves a picked show’s own choice as it is', async () => {
		rememberAudio(RIGHT_ID, 'sub');
		await pick('dub');
		expect(storedAudio(RIGHT_ID)).toBe('sub');
	});

	it('saves nothing when no audio is known yet', async () => {
		await pick(null);
		expect(storedAudio(RIGHT_ID)).toBeUndefined();
	});

	it('saves nothing for a link that failed', async () => {
		const { saved } = await pick('dub', async () => Promise.reject(new Error('down')));
		expect(saved).toBe(false);
		expect(storedAudio(RIGHT_ID)).toBeUndefined();
	});

	it('saves nothing when the show picked is the one shown: there is nothing to carry', async () => {
		const f = fake();
		f.deps.audioInForce = () => 'dub';
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		await s.start();
		s.choose({ ref: s.offer!.current, current: true, warnings: [] });
		expect(await s.confirm()).toBe(true);
		expect(storedAudio(GUESS)).toBeUndefined();
	});

	it('keeps the link when the storage refuses the choice', async () => {
		refuse = true;
		const { saved } = await pick('dub');
		expect(saved).toBe(true);
		expect(storedAudio(RIGHT_ID)).toBeUndefined();
	});
});

// The offer's reads, and the picker's searches, are reads of the page
// the session is on: each holds one of the API lane's six connections
// until it answers ($lib/navigation/visit). They take the signal of the
// arrival that asked for them, which the next arrival, or the page
// going, cancels. The rows a link writes are read without one: a link
// still out when the page goes is saved all the same.
describe('the reads of an arrival', () => {
	/** `f`'s reads, each recording the signal it was asked with. */
	function signalled(f: Fake) {
		const asked: { read: string; signal: AbortSignal | undefined }[] = [];
		const { history, resolve } = f.deps;
		const search = f.search;
		f.deps.history = (opts) => {
			asked.push({ read: 'history', signal: opts?.signal });
			return history();
		};
		f.deps.resolve = (e, opts) => {
			asked.push({ read: 'resolve', signal: opts?.signal });
			return resolve(e);
		};
		f.search = (q, opts) => {
			asked.push({ read: 'search', signal: opts?.signal });
			return search(q);
		};
		return asked;
	}

	it("take the arrival's signal, which the next arrival cancels", async () => {
		const f = fake();
		const asked = signalled(f);
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const first = asked.map((a) => a.signal);
		expect(asked.map((a) => a.read)).toEqual(['history', 'resolve']);
		expect(first.every((sig) => sig instanceof AbortSignal && !sig.aborted)).toBe(true);
		await s.arrive(CARD.id, GUESS);
		expect(first.every((sig) => sig!.aborted)).toBe(true);
		expect(asked.at(-1)!.signal!.aborted).toBe(false);
	});

	it("give the picker's searches the arrival's signal", async () => {
		const f = fake();
		const asked = signalled(f);
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const arrival = asked[0].signal;
		expect(arrival).toBeInstanceOf(AbortSignal);
		asked.length = 0;
		await s.start();
		await s.search('gintama');
		const searches = asked.filter((a) => a.read === 'search');
		expect(searches.length).toBeGreaterThan(0);
		expect(searches.every((a) => a.signal === arrival)).toBe(true);
	});

	it('are all cancelled when the page goes, and nothing they answer is shown', async () => {
		const f = fake();
		const asked = signalled(f);
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		let answer!: (hits: KitsuAnimeRef[]) => void;
		f.search = (_q, opts) => {
			asked.push({ read: 'search', signal: opts?.signal });
			return new Promise((r) => (answer = r));
		};
		void s.start();
		await vi.waitFor(() => expect(answer).toBeDefined());
		s.endReads();
		// The offer's reads, the picker's read ahead of the rows its link
		// would write, and its searches.
		const arrival = asked.filter((a) => a.signal !== undefined);
		expect(arrival.map((a) => a.read).sort()).toEqual([
			'history',
			'history',
			'resolve',
			'search',
			'search'
		]);
		expect(arrival.every((a) => a.signal!.aborted)).toBe(true);
		answer([RIGHT]);
		await new Promise((r) => setTimeout(r, 0));
		expect(s.candidates).toBeNull();
	});

	it("read the rows the opened picker's link would write with the arrival's signal, and keep no group of a cancelled read", async () => {
		const f = fake();
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		const signals: (AbortSignal | undefined)[] = [];
		const history = f.deps.history;
		let answer!: () => void;
		f.deps.history = (opts) => {
			signals.push(opts?.signal);
			return new Promise((r) => (answer = () => r(history())));
		};
		void s.start();
		await vi.waitFor(() => expect(signals.length).toBe(1));
		expect(signals[0]).toBeInstanceOf(AbortSignal);
		s.endReads();
		expect(signals[0]!.aborted).toBe(true);
		answer();
		await new Promise((r) => setTimeout(r, 0));
		// Neither the rows nor the card alone, which a failed read leaves.
		expect(s.group).toBeNull();
	});

	it('leave the rows a link writes to be read without one', async () => {
		const f = fake();
		const asked = signalled(f);
		const s = new LinkSession(f.deps);
		await s.arrive(CARD.id, GUESS);
		asked.length = 0;
		s.choose({ ref: RIGHT, current: false, warnings: [] });
		expect(await s.confirm()).toBe(true);
		expect(asked.length).toBeGreaterThan(0);
		expect(asked.every((a) => a.signal === undefined)).toBe(true);
	});
});
