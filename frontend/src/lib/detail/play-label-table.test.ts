/**
 * The show page's Play label held to a written decision table, over
 * every combination of these axes: a film (a single video) or a
 * series, the show's history (read and none, still being read, a read
 * that failed, a row, a row in while the read is still taken as out, a
 * row whose episode does not read as a number), where the backend says
 * Play goes (not answered yet,
 * could not be asked, the last episode watched, another), whether the
 * last episode was left part-way, and whether the video Play opens
 * holds the next episode too.
 *
 * The table is written from the function's docs, row by row, with `*`
 * for an input a row does not read. Every combination must match
 * exactly one row, so the table is whole and no two rows overlap, and
 * the function must answer what that row says.
 * Some combinations are ones the page does not reach — a row whose
 * episode does not read as a number, left part-way — and are in the
 * table all the same.
 *
 * A read that failed is passed to computePlayLabel as no row, read,
 * so here it is the same inputs as none found: that the page passes it
 * so, for a film as for a series, is held by the acceptance test of
 * the film's Play (tests/acceptance/detail-film-history-read). A film
 * and a series read alike while their history is read: no label, a
 * plain busy Play, so the button never names one label and then
 * another.
 */
import { describe, it, expect } from 'vitest';
import { computePlayLabel, type PlayLabelState } from './play-label';

type History = 'none' | 'reading' | 'failed' | 'row' | 'row-reading' | 'unreadable';
type Answer = 'out' | 'failed' | 'last' | 'other';

/** The episode the history row names, and the other Play can go to. */
const LAST = 5;
const OTHER = 6;

type Inputs = {
	single: boolean;
	history: History;
	answer: Answer;
	left: boolean;
	joined: boolean;
};

const AXES = {
	single: [true, false],
	history: ['none', 'reading', 'failed', 'row', 'row-reading', 'unreadable'] as History[],
	answer: ['out', 'failed', 'last', 'other'] as Answer[],
	left: [false, true],
	joined: [false, true]
};

type Any = '*';
const ANY: Any = '*';

/** A row: each input as written, `*` for any, and the label, `null`
 *  for none (the button reads a plain, busy Play). */
type Row = {
	single: boolean;
	history: History | History[];
	answer: Answer | Any;
	left: boolean | Any;
	joined: boolean | Any;
	label: PlayLabelState | null;
};

/** Episode `episode`, named as a range when its video holds the next
 *  one too. */
function named(kind: 'resume' | 'replay', episode: number, joined: boolean): PlayLabelState {
	return joined ? { kind, episode, range: `${episode}–${episode + 1}` } : { kind, episode };
}

/** A row whose episode reads as a number: the row in, whether or not
 *  the read is still taken as out. A row in is what the label reads. */
const ROW: History[] = ['row', 'row-reading'];
const ROWS_FOUND: History[] = [...ROW, 'unreadable'];
const NO_ROW: History[] = ['none', 'failed'];

const TABLE: Row[] = [
	// A film reads no episode and no answer: "Watch" never watched,
	// "Continue" left part-way, "Watch again" watched to the end.
	{ single: true, history: NO_ROW, answer: ANY, left: ANY, joined: ANY, label: { kind: 'watch' } },
	{
		single: true,
		history: ROWS_FOUND,
		answer: ANY,
		left: true,
		joined: ANY,
		label: { kind: 'continue' }
	},
	{
		single: true,
		history: ROWS_FOUND,
		answer: ANY,
		left: false,
		joined: ANY,
		label: { kind: 'watch_again' }
	},
	// No row yet is not yet no history, for a film as for a series.
	{ single: true, history: 'reading', answer: ANY, left: ANY, joined: ANY, label: null },
	{ single: false, history: 'reading', answer: ANY, left: ANY, joined: ANY, label: null },
	// A series never watched: episode 1, whatever is answered.
	{
		single: false,
		history: NO_ROW,
		answer: ANY,
		left: ANY,
		joined: ANY,
		label: { kind: 'episode_one' }
	},
	// With history, the label waits for the backend's answer, and says
	// it could not check when it could not be asked.
	{ single: false, history: ROWS_FOUND, answer: 'out', left: ANY, joined: ANY, label: null },
	{
		single: false,
		history: ROWS_FOUND,
		answer: 'failed',
		left: ANY,
		joined: ANY,
		label: { kind: 'unchecked' }
	},
	...[false, true].flatMap((joined): Row[] => [
		// Play goes back to the last episode watched: a replay, unless it
		// was left part-way, which continues it.
		{
			single: false,
			history: ROW,
			answer: 'last',
			left: false,
			joined,
			label: named('replay', LAST, joined)
		},
		{
			single: false,
			history: ROW,
			answer: 'last',
			left: true,
			joined,
			label: named('resume', LAST, joined)
		},
		// A row whose episode does not read names no last episode: the
		// answer continues.
		{
			single: false,
			history: 'unreadable',
			answer: 'last',
			left: ANY,
			joined,
			label: named('resume', LAST, joined)
		},
		// Play goes on to another episode: it continues there.
		{
			single: false,
			history: ROWS_FOUND,
			answer: 'other',
			left: ANY,
			joined,
			label: named('resume', OTHER, joined)
		}
	])
];

function every(): Inputs[] {
	const out: Inputs[] = [];
	for (const single of AXES.single)
		for (const history of AXES.history)
			for (const answer of AXES.answer)
				for (const left of AXES.left)
					for (const joined of AXES.joined) out.push({ single, history, answer, left, joined });
	return out;
}

function matches(row: Row, at: Inputs): boolean {
	const history = Array.isArray(row.history) ? row.history : [row.history];
	return (
		row.single === at.single &&
		history.includes(at.history) &&
		(row.answer === ANY || row.answer === at.answer) &&
		(row.left === ANY || row.left === at.left) &&
		(row.joined === ANY || row.joined === at.joined)
	);
}

function labelOf(at: Inputs): PlayLabelState | null {
	const resumeEntry =
		at.history === 'row' || at.history === 'row-reading'
			? { ep_no: String(LAST) }
			: at.history === 'unreadable'
				? { ep_no: 'Special' }
				: null;
	const defaultEpisode = at.answer === 'last' ? LAST : at.answer === 'other' ? OTHER : null;
	return computePlayLabel({
		isSingleVideo: at.single,
		resumeEntry,
		defaultEpisode,
		leftPartWay: at.left,
		unanswered: at.answer === 'failed',
		// Read and none, or a read that failed: the page has settled.
		historyUnread: at.history === 'reading' || at.history === 'row-reading',
		unitLast: (episode) => (at.joined ? episode + 1 : null)
	});
}

describe('computePlayLabel against its written table', () => {
	it('every combination of the axes is one row of the table', () => {
		const all = every();
		expect(all).toHaveLength(2 * 6 * 4 * 2 * 2);
		const unmatched = all.filter((at) => TABLE.filter((row) => matches(row, at)).length !== 1);
		expect(unmatched).toEqual([]);
	});

	it('every row of the table is reached', () => {
		const all = every();
		expect(TABLE.filter((row) => !all.some((at) => matches(row, at)))).toEqual([]);
	});

	it('every combination is labelled as its row says', () => {
		const differing = every()
			.map((at) => ({
				at,
				got: labelOf(at),
				want: TABLE.find((row) => matches(row, at))?.label
			}))
			.filter(({ got, want }) => JSON.stringify(got) !== JSON.stringify(want));
		expect(differing).toEqual([]);
	});
});
