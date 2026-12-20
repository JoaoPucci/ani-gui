import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	fetchEpisodePage,
	kitsuPagesForUiPage,
	type EpisodePageLanding,
	type EpisodePageRead
} from './episode-page-fetch';

// Episodes are their numbers here; Kitsu pages hold 20, the grid 12.
const KITSU = 20;
const UI = 12;

function kitsuPage(p: number, total = 60): number[] {
	const out: number[] = [];
	for (let n = (p - 1) * KITSU + 1; n <= Math.min(p * KITSU, total); n++) out.push(n);
	return out;
}

/** A visit as `$lib/navigation/visit` makes one: `keep` settles only
 *  while it lasts. `endOnSettle` ends it the moment `keep` has settled a
 *  read, before the code after the read's await runs: the viewer
 *  leaving the show in that window. */
function visit(opts: { endOnSettle?: boolean } = {}) {
	let ended = false;
	return {
		get ended() {
			return ended;
		},
		end() {
			ended = true;
		},
		keep<T>(read: Promise<T>): Promise<T> {
			return new Promise<T>((resolve, reject) => {
				read.then(
					(value) => {
						if (ended) return;
						resolve(value);
						if (opts.endOnSettle) ended = true;
					},
					(error: unknown) => {
						if (!ended) reject(error);
					}
				);
			});
		}
	};
}

/** The page's side of one read, recorded. */
function page(opts: {
	visit?: ReturnType<typeof visit>;
	answer?: (kitsuPage: number) => Promise<number[]>;
}) {
	const loading: boolean[] = [];
	const landed: EpisodePageLanding<number>[] = [];
	const warmed: number[] = [];
	const asked: number[] = [];
	const failures: unknown[] = [];
	const read: EpisodePageRead<number> = {
		uiPageSize: UI,
		kitsuPageSize: KITSU,
		visit: opts.visit ?? visit(),
		readKitsuPage: (p) => {
			asked.push(p);
			return opts.answer ? opts.answer(p) : Promise.resolve(kitsuPage(p));
		},
		episodeNumber: (n) => n,
		setLoading: (l) => loading.push(l),
		land: (l) => landed.push(l),
		failed: (thrown) => failures.push(thrown),
		warm: (p) => warmed.push(p)
	};
	return { read, loading, landed, warmed, asked, failures };
}

const range = (from: number, to: number) =>
	Array.from({ length: to - from + 1 }, (_, k) => from + k);

describe('kitsuPagesForUiPage', () => {
	it("names the Kitsu pages that hold a UI page's episodes", () => {
		expect(kitsuPagesForUiPage(1, 12, 20)).toEqual([1]);
		expect(kitsuPagesForUiPage(2, 12, 20)).toEqual([1, 2]);
		expect(kitsuPagesForUiPage(9, 12, 20)).toEqual([5, 6]);
	});

	it('names none for a page whose episode numbers are past the safe integers', () => {
		// Past 2^53 a count stops counting (n + 1 === n), and a loop over
		// the pages never ends.
		expect(kitsuPagesForUiPage(Number.MAX_SAFE_INTEGER, 12, 20)).toEqual([]);
		expect(kitsuPagesForUiPage(1e300, 5, 20)).toEqual([]);
		expect(kitsuPagesForUiPage(Infinity, 12, 20)).toEqual([]);
	});
});

describe('kitsuPagesForUiPage (properties)', () => {
	it('covers the UI page with consecutive Kitsu pages, and no more', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 1_000_000 }),
				fc.integer({ min: 1, max: 30 }),
				fc.integer({ min: 1, max: 40 }),
				(uiPage, uiSize, kitsuSize) => {
					const pages = kitsuPagesForUiPage(uiPage, uiSize, kitsuSize);
					const start = (uiPage - 1) * uiSize + 1;
					const end = uiPage * uiSize;
					return (
						pages.length > 0 &&
						pages.every((p, i) => i === 0 || p === pages[i - 1] + 1) &&
						(pages[0] - 1) * kitsuSize < start &&
						start <= pages[0] * kitsuSize &&
						(pages.at(-1)! - 1) * kitsuSize < end &&
						end <= pages.at(-1)! * kitsuSize
					);
				}
			)
		);
	});
});

describe('fetchEpisodePage', () => {
	it('marks the grid loading before it waits on anything', () => {
		const p = page({ answer: () => new Promise<number[]>(() => {}) });
		void fetchEpisodePage(1, p.read);
		expect(p.loading).toEqual([true]);
	});

	it("lands a page Kitsu answered on that page's episodes, then warms its neighbours", async () => {
		const p = page({});
		await fetchEpisodePage(2, p.read);
		expect(p.asked).toEqual([1, 2]);
		expect(p.landed).toEqual([{ page: 2, rows: range(13, 24), failed: false, reason: undefined }]);
		expect(p.warmed).toEqual([2]);
		expect(p.loading).toEqual([true, false]);
	});

	it('lands a page Kitsu answered in part on the part it answered, and warms nothing', async () => {
		const boom = new Error('kitsu');
		const p = page({
			answer: (k) => (k === 2 ? Promise.reject(boom) : Promise.resolve(kitsuPage(k)))
		});
		await fetchEpisodePage(2, p.read);
		expect(p.landed).toEqual([{ page: 2, rows: range(13, 20), failed: true, reason: boom }]);
		expect(p.warmed).toEqual([]);
		expect(p.loading).toEqual([true, false]);
	});

	it('lands a page that failed whole with no rows', async () => {
		const p = page({ answer: () => Promise.reject(null) });
		await fetchEpisodePage(3, p.read);
		expect(p.landed).toEqual([{ page: 3, rows: [], failed: true, reason: null }]);
		expect(p.warmed).toEqual([]);
	});

	it('reads a page below 1 as page 1', async () => {
		const p = page({});
		await fetchEpisodePage(0, p.read);
		expect(p.landed[0]?.page).toBe(1);
	});

	it('gives nothing to the grid once the viewer left the show, its loading flag included', async () => {
		// The window `keep` cannot close: the read settled, then the
		// viewer moved to another show before the code after its await
		// ran. The next show's read owns the grid and its loading flag.
		const p = page({ visit: visit({ endOnSettle: true }) });
		await fetchEpisodePage(1, p.read);
		expect(p.landed).toEqual([]);
		expect(p.warmed).toEqual([]);
		expect(p.loading).toEqual([true]);
	});

	it('gives nothing to the grid for a read still out when the viewer left', async () => {
		let answer: (rows: number[]) => void = () => {};
		const v = visit();
		const p = page({ visit: v, answer: () => new Promise<number[]>((r) => (answer = r)) });
		const done = fetchEpisodePage(1, p.read);
		v.end();
		answer(kitsuPage(1));
		await Promise.race([done, new Promise((r) => setTimeout(r, 20))]);
		expect(p.landed).toEqual([]);
		expect(p.loading).toEqual([true]);
	});
});

describe('fetchEpisodePage — a throw nobody holds', () => {
	// The pages start the read with `void`: a step that throws is
	// settled here, logged once, and never rejects.
	afterEach(() => vi.restoreAllMocks());
	const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

	it('says the read failed when landing it throws, and lets loading go', async () => {
		const logged = quiet();
		const p = page({});
		const thrown = new Error('the failure cannot be worded');
		p.read.land = () => {
			throw thrown;
		};
		await expect(fetchEpisodePage(1, p.read)).resolves.toBeUndefined();
		expect(p.failures).toEqual([thrown]);
		expect(p.loading).toEqual([true, false]);
		expect(p.warmed).toEqual([]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('says nothing more when warming the neighbours throws once the grid landed', async () => {
		const logged = quiet();
		const p = page({});
		p.read.warm = () => {
			throw new Error('the warm cannot start');
		};
		await fetchEpisodePage(1, p.read);
		expect(p.landed).toHaveLength(1);
		expect(p.failures).toEqual([]);
		expect(p.loading).toEqual([true, false]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing for a throw once the viewer left the show', async () => {
		quiet();
		const v = visit({ endOnSettle: true });
		const p = page({ visit: v });
		p.read.episodeNumber = () => {
			throw new Error('late');
		};
		await fetchEpisodePage(1, p.read);
		expect(p.failures).toEqual([]);
	});

	it('never rejects; a throw before the grid landed is said exactly once', async () => {
		await fc.assert(
			fc.asyncProperty(fc.constantFrom('episodeNumber', 'land', 'warm', 'none'), async (step) => {
				const logged = quiet();
				const p = page({});
				const thrown = new Error(step);
				if (step !== 'none') {
					(p.read as unknown as Record<string, () => never>)[step] = () => {
						throw thrown;
					};
				}
				await fetchEpisodePage(1, p.read);
				const before = step === 'episodeNumber' || step === 'land';
				expect(p.failures).toEqual(before ? [thrown] : []);
				expect(p.loading.at(-1)).toBe(false);
				expect(logged).toHaveBeenCalledTimes(step === 'none' ? 0 : 1);
				logged.mockRestore();
			})
		);
	});
});
