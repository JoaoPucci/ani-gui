import { describe, expect, it } from 'vitest';
import type { AiringStatus } from '$lib/api';
import { downloadTop, type KnownEpisodes } from './download-top';

// How far a download dialog's All goes, held to a reference model over
// every input of small domains, in the shape of the picker's oracle
// (tests/picker-oracle/README.md): a rule table in plain words, an
// implementation of it written from the docs and the module's comments,
// and an exhaustive comparison with the code. A disagreement names its
// input.
//
// The rule, as docs/sources.md ("How far a download goes") and the
// comments of download-top.ts state it:
//
// | What is known                                   | All goes as far as                          |
// |-------------------------------------------------|---------------------------------------------|
// | the switch on, and the sources' check counted   | the sources' count                          |
// | otherwise, a source count and Kitsu's count     | the smaller of the two                      |
// | otherwise, one of them                          | that one                                    |
// | neither, and Kitsu's list still being read      | nothing (null)                              |
// | neither, the list read, what has aired known    | what has aired                              |
// | neither, and nothing aired known                | nothing (null)                              |
// | what has aired, beside a count                  | lowers it, never raises it                  |
// | an episode playing in the audio downloaded      | raises a count to it, never past a source's |
// | an episode playing in the other audio           | changes nothing                             |
//
// Kitsu's count:
//
// | Kitsu's list and total                          | Kitsu's count                               |
// |-------------------------------------------------|---------------------------------------------|
// | a total announced                               | the total, or the last episode of the       |
// |                                                 | list's first page where the list starts at  |
// |                                                 | episode 1 and goes further                  |
// | no total, the list not read                     | none                                        |
// | no total, a list a grid page long or more, the  | none: it may go on                          |
// | page's drawn episodes counted in                |                                             |
// | no total, a list holding an episode past a      | none: it may go on, however few it counts   |
// | grid page                                       |                                             |
// | no total, a list holding no episodes            | none: the show has no count, not 0          |
// | no total, a whole list short of the episode     | none                                        |
// | playing                                         |                                             |
// | no total, a whole list                          | its last episode, or how many it holds with |
// |                                                 | the episodes the page draws, if more        |
//
// A list's numbers are its rows' whole numbers on the first page of
// Kitsu's list (1 to 20): a row's `number`, or its `relative_number`
// where it has none, as $lib/detail/listed-episodes reads a row. A
// number past that is a stray, and says nothing. A recap's 8.5 is not
// a whole number.

/** A page of the show page's grid; a list this long or longer may go
 *  on ($lib/detail/listed-episodes). */
const GRID_PAGE = 12;
/** A page of Kitsu's list ($lib/history/resolve). */
const KITSU_PAGE = 20;

type Rows = KnownEpisodes['rows'];

/** The whole numbers a list holds on its first page. */
function numbersOn(rows: Rows): number[] {
	const out: number[] = [];
	for (const row of rows ?? []) {
		const n = row.number ?? row.relative_number;
		if (n !== null && Number.isInteger(n) && n >= 1 && n <= KITSU_PAGE) out.push(n);
	}
	return out;
}

/** The episodes of the grid's first page the list holds or the page
 *  draws anyway (`cap`), as a set. */
function gridEpisodes(rows: Rows, cap: number | null): Set<number> {
	const shown = new Set(numbersOn(rows).filter((n) => n <= GRID_PAGE));
	for (let n = 1; n <= GRID_PAGE && n <= (cap ?? 0); n++) shown.add(n);
	return shown;
}

/** Kitsu's count, by the second table. */
function kitsuModel(k: KnownEpisodes): number | null {
	const numbers = numbersOn(k.rows);
	if (k.announced !== null) {
		const further = numbers.includes(1) ? Math.max(...numbers) : 0;
		return Math.max(k.announced, further);
	}
	if (k.rows === null) return null;
	const shown = gridEpisodes(k.rows, k.cap);
	if (shown.size >= GRID_PAGE) return null;
	if (numbers.some((n) => n > GRID_PAGE)) return null;
	if (shown.size === 0) return null;
	const last = Math.max(shown.size, ...numbers);
	if (k.playing !== null && last < Math.floor(k.playing)) return null;
	return last;
}

/** All's last episode, by the first table. */
function model(k: KnownEpisodes): number | null {
	const aired = k.airing?.aired ?? null;
	const kitsu = kitsuModel(k);
	let count: number | null;
	if (k.sourcesOn && k.playable !== null) count = k.playable;
	else if (k.playable !== null && kitsu !== null) count = Math.min(k.playable, kitsu);
	else count = k.playable ?? kitsu;
	if (count === null) {
		if (k.listOut || aired === null) return null;
		count = aired;
	} else if (aired !== null && aired < count) {
		count = aired;
	}
	if (k.inOther || k.playing === null) return count;
	const raised = Math.max(count, Math.floor(k.playing));
	return k.playable === null ? raised : Math.min(raised, k.playable);
}

/** The show page's rule in 0.19.0 (`airedCap(minCap(known, playable),
 *  airing)` in routes/anime/[id]/+page.svelte): Kitsu's list counted
 *  when it holds fewer than a grid page of the first page's episodes,
 *  those the page drew past it included, the smaller of that and the
 *  source's count, no further than what has aired. `cap` was the page's
 *  draw (`stripCap`), as it is now. */
function rule019(k: KnownEpisodes): number | null {
	const known = (() => {
		if (k.rows === null) return null;
		const size = gridEpisodes(k.rows, k.cap).size;
		return size < GRID_PAGE ? size : null;
	})();
	const smaller =
		known === null ? k.playable : k.playable === null ? known : Math.min(known, k.playable);
	const aired = k.airing?.aired ?? null;
	if (aired === null) return smaller;
	return smaller === null ? aired : Math.min(smaller, aired);
}

const row = (number: number) => ({ number, relative_number: null });
const from = (first: number, last: number) =>
	Array.from({ length: last - first + 1 }, (_, i) => row(first + i));
/** A list Kitsu numbers by the season alone. */
const relative = (last: number) =>
	Array.from({ length: last }, (_, i) => ({ number: null, relative_number: i + 1 }));

/** The lists: none read, one holding nothing, 1..k, one starting at
 *  episode 2, one with a gap, one with a recap, ones with a stray number
 *  past the page (just past it, and far past), one starting at episode
 *  0, and ones numbered by the season alone. */
const ROWS: readonly { name: string; rows: Rows }[] = [
	{ name: 'unread', rows: null },
	{ name: 'empty', rows: [] },
	...[1, 7, 8, 11, 12, 13, 20].map((k) => ({ name: `1..${k}`, rows: from(1, k) })),
	...[3, 8, 12, 13].map((k) => ({ name: `2..${k}`, rows: from(2, k) })),
	{ name: '1,2,3,5', rows: [row(1), row(2), row(3), row(5)] },
	{ name: '1,2,3,13', rows: [row(1), row(2), row(3), row(13)] },
	{ name: '1..8 + recap 8.5', rows: [...from(1, 8), row(8.5)] },
	{ name: '1..8 + stray 21', rows: [...from(1, 8), row(21)] },
	{ name: '1..8 + stray 99', rows: [...from(1, 8), row(99)] },
	{ name: '1..12 + stray 99', rows: [...from(1, 12), row(99)] },
	{ name: 'stray 99 alone', rows: [row(99)] },
	{ name: '0..8', rows: from(0, 8) },
	{ name: 'relative 1..8', rows: relative(8) },
	{ name: 'relative 1..13', rows: relative(13) }
];

const aired = (n: number | null): AiringStatus | null =>
	n === null ? null : ({ aired: n } as AiringStatus);

/** The counts around every edge the rule has: none, 0, the first, a
 *  short list's end, a grid page either side, and past a Kitsu page. */
const PLAYABLE: readonly (number | null)[] = [null, 0, 1, 8, 12, 13, 25];
const ANNOUNCED: readonly (number | null)[] = [null, 0, 8, 12, 13, 25];
const CAP: readonly (number | null)[] = [null, 0, 8, 12, 13];
const AIRED: readonly (number | null | 'unknown')[] = [null, 'unknown', 0, 8, 12, 13, 25];
/** 8.5: a recap after episode 8. */
const PLAYING: readonly (number | null)[] = [null, 1, 8, 8.5, 12, 13, 25];
/** The others, while one count goes over every value 0..25. */
const SMALL: readonly (number | null)[] = [null, 8, 13];
const EVERY: readonly number[] = Array.from({ length: 26 }, (_, i) => i);
const FLAGS = [false, true] as const;

/** Every input: the counts over their edges together, and each count
 *  over every value 0..25 with the others over `SMALL`. */
function* inputs(): Generator<KnownEpisodes> {
	yield* product(PLAYABLE, ANNOUNCED, CAP, AIRED, PLAYING);
	for (const field of ['playable', 'announced', 'cap', 'aired', 'playing'] as const) {
		const one = (f: typeof field) => (f === field ? EVERY : SMALL);
		yield* product(one('playable'), one('announced'), one('cap'), one('aired'), one('playing'));
	}
}

function* product(
	playables: readonly (number | null)[],
	announceds: readonly (number | null)[],
	caps: readonly (number | null)[],
	aireds: readonly (number | null | 'unknown')[],
	playings: readonly (number | null)[]
): Generator<KnownEpisodes> {
	for (const { rows } of ROWS)
		for (const playable of playables)
			for (const announced of announceds)
				for (const cap of caps)
					for (const a of aireds)
						for (const playing of playings)
							for (const inOther of FLAGS)
								for (const sourcesOn of FLAGS)
									for (const listOut of FLAGS)
										yield {
											playable,
											rows,
											announced,
											cap,
											// A schedule that has not said how many aired.
											airing: a === 'unknown' ? ({ aired: null } as AiringStatus) : aired(a),
											playing,
											inOther,
											sourcesOn,
											listOut
										};
}

const shown = (k: KnownEpisodes) =>
	JSON.stringify({
		...k,
		rows: ROWS.find((r) => r.rows === k.rows)?.name,
		airing: k.airing === null ? null : k.airing.aired
	});

/** Why 0.20.0 offers more than 0.19.0 for a show page's input, by the
 *  docs, or `null` when nothing in them says it should. First match. */
function whyMore(k: KnownEpisodes): string | null {
	const grid = k.rows === null ? null : gridEpisodes(k.rows, k.cap);
	const known = grid !== null && grid.size < GRID_PAGE ? grid.size : null;
	const numbers = numbersOn(k.rows);
	// 0.19.0 went by the smaller of the source's count and a whole list,
	// and by the source's count alone with no whole list.
	if (known === null) return null;
	// "That count shows the sources have the episodes, so a season that
	// ran past Kitsu's count is offered whole."
	if (k.sourcesOn && k.playable !== null) {
		return k.playable > known ? "the sources' count, past Kitsu's list" : null;
	}
	// "A list that holds no episodes counts none: the show has no count,
	// not a count of 0." 0.19.0 offered 0.
	if (known === 0) return 'a list holding nothing counts none';
	// "One that holds an episode past a page of the grid may go on,
	// however few it counts."
	if (numbers.some((n) => n > GRID_PAGE)) return 'a list past a grid page may go on';
	// "As far as Kitsu's count (its announced total, ...)".
	if (k.announced !== null && k.announced > known) return 'the announced total, past the list';
	// "The list may leave episodes out before its last, the first one
	// too." 0.19.0 counted the episodes, not their last number.
	if (Math.max(...numbers) > known) return 'the last episode listed, past how many are';
	return null;
}

/** Each case walks millions of inputs: a few seconds alone, longer
 *  beside a whole suite run in parallel, as the pre-commit hook runs it. */
const WALK = { timeout: 60_000 };

describe('downloadTop, against a reference model of its documented rule', () => {
	it('agrees with the model on every input', WALK, () => {
		const disagree: string[] = [];
		let seen = 0;
		for (const k of inputs()) {
			seen++;
			const want = model(k);
			const got = downloadTop(k);
			if (got !== want && disagree.length < 10)
				disagree.push(`${shown(k)}: model ${want}, downloadTop ${got}`);
		}
		expect(seen).toBeGreaterThan(1_000_000);
		expect(disagree).toEqual([]);
	});

	it('offers more than the 0.19.0 show page only where the docs say it does', WALK, () => {
		const more = new Map<string, number>();
		const unexplained: string[] = [];
		for (const k of inputs()) {
			// The 0.19.0 rule is the show page's: no episode playing.
			if (k.playing !== null || k.inOther) continue;
			const now = downloadTop(k);
			const then = rule019(k);
			if (now === null || then === null || now <= then) continue;
			const why = whyMore(k);
			if (why === null) {
				if (unexplained.length < 10) unexplained.push(`${shown(k)}: 0.19.0 ${then}, now ${now}`);
				continue;
			}
			more.set(why, (more.get(why) ?? 0) + 1);
		}
		expect(unexplained).toEqual([]);
		expect([...more.keys()].sort()).toEqual(
			[
				"the sources' count, past Kitsu's list",
				'a list holding nothing counts none',
				'a list past a grid page may go on',
				'the announced total, past the list',
				'the last episode listed, past how many are'
			].sort()
		);
	});

	it("offers more than 0.19.0 for the sources' count only with the switch on", WALK, () => {
		// With the switch off the source's count is held to Kitsu's, as in
		// 0.19.0: a whole list and no total, both alike.
		for (const playable of EVERY) {
			for (const sourcesOn of FLAGS) {
				const k: KnownEpisodes = {
					playable,
					rows: from(1, 8),
					announced: null,
					cap: null,
					airing: null,
					playing: null,
					inOther: false,
					sourcesOn,
					listOut: false
				};
				expect(downloadTop(k)).toBe(sourcesOn ? playable : Math.min(playable, 8));
				expect(rule019(k)).toBe(Math.min(playable, 8));
			}
		}
	});
});
