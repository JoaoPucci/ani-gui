import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import {
	answeredRows,
	decideEpisodeFetchAction,
	parsePageParam,
	settleEpisodeFetch
} from './url-deeplink';

const params = (qs: string) => new URLSearchParams(qs);

describe('parsePageParam', () => {
	it('returns 1 when ?page= is absent', () => {
		expect(parsePageParam(params(''))).toBe(1);
	});

	it('returns the parsed integer for valid ?page=', () => {
		expect(parsePageParam(params('page=2'))).toBe(2);
		expect(parsePageParam(params('page=42'))).toBe(42);
	});

	it('falls back to 1 for a page whose episode numbers are past the safe integers', () => {
		// ?page=1000000000000000 on a 12-a-page grid names episodes near
		// 1.2e16: past 2^53, where counting through them never ends.
		expect(parsePageParam(params('page=1000000000000000'), 12)).toBe(1);
		expect(parsePageParam(params('page=9007199254740993'))).toBe(1);
		expect(parsePageParam(params('page=1e400'))).toBe(1);
		// The last page whose episodes are all safe is kept.
		const last = Math.floor(Number.MAX_SAFE_INTEGER / 12);
		expect(parsePageParam(params(`page=${last}`), 12)).toBe(last);
		expect(parsePageParam(params(`page=${last + 1}`), 12)).toBe(1);
	});

	it('falls back to 1 for non-numeric or non-positive values', () => {
		expect(parsePageParam(params('page=foo'))).toBe(1);
		expect(parsePageParam(params('page=0'))).toBe(1);
		expect(parsePageParam(params('page=-3'))).toBe(1);
	});
});

describe('decideEpisodeFetchAction', () => {
	it("returns 'fetch-initial' on the first load (episodes null)", () => {
		const got = decideEpisodeFetchAction({
			episodes: null,
			episodesPage: 1,
			episodesLoading: false,
			targetPage: 1
		});
		expect(got).toBe('fetch-initial');
	});

	it("returns 'fetch-initial' even when targetPage is past 1", () => {
		// e.g. user deep-linked to ?page=2 — we still need a fresh
		// initial fetch, just with a different page number.
		const got = decideEpisodeFetchAction({
			episodes: null,
			episodesPage: 1,
			episodesLoading: false,
			targetPage: 2
		});
		expect(got).toBe('fetch-initial');
	});

	it("returns 'noop' while the first fetch is out", () => {
		// The page-driving effect re-runs on the loading flag the first
		// fetch sets; asked again then, it sent that fetch twice.
		const got = decideEpisodeFetchAction({
			episodes: null,
			episodesPage: 1,
			episodesLoading: true,
			targetPage: 2
		});
		expect(got).toBe('noop');
	});

	it("returns 'noop' when the target matches the current page", () => {
		const got = decideEpisodeFetchAction({
			episodes: [],
			episodesPage: 2,
			episodesLoading: false,
			targetPage: 2
		});
		expect(got).toBe('noop');
	});

	it("returns 'noop' while a fetch is already in flight", () => {
		// Defends against the effect double-firing on its own state
		// writes (episodesPage transitioning, etc.).
		const got = decideEpisodeFetchAction({
			episodes: [],
			episodesPage: 1,
			episodesLoading: true,
			targetPage: 2
		});
		expect(got).toBe('noop');
	});

	it("returns 'fetch' when the URL target diverges from the current page", () => {
		const got = decideEpisodeFetchAction({
			episodes: [],
			episodesPage: 1,
			episodesLoading: false,
			targetPage: 2
		});
		expect(got).toBe('fetch');
	});
});

// — Properties ──────────────────────────────────────────────────────
//
// Both URL parsers must coerce *any* user-controlled query-string
// value into the type the downstream effect expects, never throw,
// and never return out-of-range numbers. fast-check exercises the
// space of inputs (numbers, garbage, exotic unicode) and shrinks any
// failure to a minimal counter-example.

describe('parsePageParam (properties)', () => {
	it('returns >= 1 for any input', () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 50 }), (raw) => {
				const sp = new URLSearchParams();
				sp.set('page', raw);
				return parsePageParam(sp) >= 1;
			})
		);
	});

	it('returns the integer value for any positive integer string', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 1_000_000 }), (n) => {
				const sp = new URLSearchParams();
				sp.set('page', String(n));
				return parsePageParam(sp) === n;
			})
		);
	});

	it('returns 1 for any non-positive integer or non-numeric input', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ max: 0 }).map(String),
					// Non-numeric strings: anything that fails parseInt to a
					// finite positive number. Bias toward letter-only.
					fc.string({ minLength: 1, maxLength: 10 }).filter((s) => {
						const n = parseInt(s, 10);
						return !(Number.isFinite(n) && n > 0);
					})
				),
				(raw) => {
					const sp = new URLSearchParams();
					sp.set('page', raw);
					return parsePageParam(sp) === 1;
				}
			)
		);
	});
});

describe('parsePageParam (properties over huge pages)', () => {
	it('returns a page whose episode numbers are all safe integers, whatever the URL says', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.bigInt({ min: 1n, max: 10n ** 30n }).map(String),
					fc.double({ min: 1, max: 1e300, noNaN: true }).map(String),
					fc.string({ maxLength: 40 })
				),
				fc.integer({ min: 1, max: 40 }),
				(raw, pageSize) => {
					const sp = new URLSearchParams();
					sp.set('page', raw);
					const got = parsePageParam(sp, pageSize);
					return got >= 1 && Number.isSafeInteger(got * pageSize);
				}
			)
		);
	});
});

describe('decideEpisodeFetchAction (properties)', () => {
	it("returns 'fetch-initial' iff episodes is null and no fetch is out", () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 1, max: 10 }),
				fc.boolean(),
				fc.integer({ min: 1, max: 10 }),
				(episodesNull, episodesPage, episodesLoading, targetPage) => {
					const action = decideEpisodeFetchAction({
						episodes: episodesNull ? null : [],
						episodesPage,
						episodesLoading,
						targetPage
					});
					const initial = episodesNull && !episodesLoading;
					return initial ? action === 'fetch-initial' : action !== 'fetch-initial';
				}
			)
		);
	});

	it('never asks while a fetch is already in flight', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 1, max: 10 }),
				fc.integer({ min: 1, max: 10 }),
				(episodesNull, episodesPage, targetPage) => {
					const action = decideEpisodeFetchAction({
						episodes: episodesNull ? null : [],
						episodesPage,
						episodesLoading: true,
						targetPage
					});
					return action === 'noop';
				}
			)
		);
	});
});

describe('settleEpisodeFetch', () => {
	it('lands on the page it asked for with the rows it was answered', () => {
		expect(settleEpisodeFetch(3, ['a', 'b'])).toEqual({ page: 3, rows: ['a', 'b'] });
	});

	it('lands on the page it asked for with no rows when it failed', () => {
		// The grid then shows that page's playable episodes as
		// placeholders, under the note that says Kitsu failed.
		expect(settleEpisodeFetch(3, null)).toEqual({ page: 3, rows: [] });
	});

	it('leaves nothing for the page-driving effect to ask again after a failure', () => {
		// Opened on ?page=2: the first fetch fails. Before, the grid
		// stayed on page 1, the effect saw the URL still ahead of it,
		// and asked for page 2 again — on every failure, for as long
		// as the page was open.
		const settled = settleEpisodeFetch(2, null);
		const action = decideEpisodeFetchAction({
			episodes: settled.rows,
			episodesPage: settled.page,
			episodesLoading: false,
			targetPage: 2
		});
		expect(action).toBe('noop');
	});
});

describe('settleEpisodeFetch (properties)', () => {
	const answer = fc.option(fc.array(fc.integer(), { maxLength: 30 }), { nil: null });

	it('always lands on the page it asked for', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 1000 }), answer, (page, rows) => {
				return settleEpisodeFetch(page, rows).page === page;
			})
		);
	});

	it('shows the answer it was given, and nothing when it failed', () => {
		fc.assert(
			fc.property(fc.integer({ min: 1, max: 1000 }), answer, (page, rows) => {
				const got = settleEpisodeFetch(page, rows).rows;
				return JSON.stringify(got) === JSON.stringify(rows ?? []);
			})
		);
	});

	// The loop itself: the page-driving effect re-runs whenever the
	// state it reads changes, a fetch settling included. Driven against
	// a Kitsu that fails every page, it may ask once per page the URL
	// names, and then must stop.
	it('asks at most once for a page the URL names while every fetch fails', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.integer({ min: 1, max: 10 }),
				fc.integer({ min: 1, max: 10 }),
				(startEmpty, startPage, targetPage) => {
					let episodes: readonly unknown[] | null = startEmpty ? null : [];
					let episodesPage = startPage;
					let asked = 0;
					for (let run = 0; run < 5; run++) {
						const action = decideEpisodeFetchAction({
							episodes,
							episodesPage,
							episodesLoading: false,
							targetPage
						});
						if (action === 'noop') break;
						asked += 1;
						const settled = settleEpisodeFetch(targetPage, null);
						episodes = settled.rows;
						episodesPage = settled.page;
					}
					return asked <= 1;
				}
			)
		);
	});

	it('still asks for another page the URL moves to after a failure', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 10 }),
				fc.integer({ min: 1, max: 10 }),
				(failedPage, nextPage) => {
					fc.pre(failedPage !== nextPage);
					const settled = settleEpisodeFetch(failedPage, null);
					return (
						decideEpisodeFetchAction({
							episodes: settled.rows,
							episodesPage: settled.page,
							episodesLoading: false,
							targetPage: nextPage
						}) === 'fetch'
					);
				}
			)
		);
	});
});

describe('answeredRows', () => {
	const ok = <T>(value: T): PromiseSettledResult<T> => ({ status: 'fulfilled', value });
	const failed = (reason: unknown): PromiseSettledResult<never> => ({ status: 'rejected', reason });

	it('keeps every row when every Kitsu page answered', () => {
		expect(answeredRows([ok([1, 2]), ok([3])])).toEqual({
			rows: [1, 2, 3],
			failed: false,
			reason: undefined
		});
	});

	it('keeps the rows of the pages that answered when another failed', () => {
		// A UI page can span two Kitsu pages: the one that answered is
		// shown, not dropped with the one that failed.
		const boom = new Error('kitsu');
		expect(answeredRows([ok([13, 14]), failed(boom)])).toEqual({
			rows: [13, 14],
			failed: true,
			reason: boom
		});
	});

	it('names the first failure when every page failed', () => {
		const first = new Error('first');
		expect(answeredRows([failed(first), failed(new Error('second'))])).toEqual({
			rows: [],
			failed: true,
			reason: first
		});
	});

	it('counts a page that failed with no reason as failed', () => {
		// The API client rejects an error answer with no body with null.
		expect(answeredRows([failed(null)])).toEqual({ rows: [], failed: true, reason: null });
	});
});

describe('answeredRows (properties)', () => {
	it('keeps the answered rows in order and fails iff a page failed', () => {
		fc.assert(
			fc.property(
				fc.array(fc.option(fc.array(fc.integer(), { maxLength: 5 }), { nil: null }), {
					maxLength: 4
				}),
				(pages) => {
					const settled: PromiseSettledResult<number[]>[] = pages.map((p) =>
						p === null ? { status: 'rejected', reason: 'x' } : { status: 'fulfilled', value: p }
					);
					const got = answeredRows(settled);
					const rows = pages.flatMap((p) => p ?? []);
					return (
						JSON.stringify(got.rows) === JSON.stringify(rows) && got.failed === pages.includes(null)
					);
				}
			)
		);
	});
});
