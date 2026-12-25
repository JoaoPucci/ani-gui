/**
 * What a Continue card asks the backend about where its click goes
 * (`POST /api/availability/steps`): the row's episode as the history
 * reads it, the cap the card draws with and whether that episode was
 * left part-way. The answer — on to the next episode, the last one
 * again at the cap, back to one left part-way — is the backend's
 * (offer/steps.rs), the same rule the show page's Play follows.
 */
import type { AiringStatus, HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { StepsAsk } from '$lib/availability/steps';
import { resumeCap } from '$lib/detail/episode-caps';
import { parseHistoryEpisode } from '$lib/play/episode-number';
import { copyAsked } from './copy-asked';
import { stepsCapOf } from './resume-asks';

/** The ask for one row. A row whose episode does not read as one asks
 *  as a row with no history, which the backend answers with episode
 *  1; part-way is then not asked about. The ask names the show, and
 *  the audio `modeOf` says it plays in, so a file that holds several
 *  episodes is stepped past. */
export function continueAsk(
	row: Pick<HistoryEntry, 'ep_no'>,
	kitsuId: string,
	cap: number | null,
	leftPartWay?: (kitsuId: string, episode: number) => boolean,
	modeOf?: (kitsuId: string) => string | null,
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined
): StepsAsk {
	const last = parseHistoryEpisode(row.ep_no);
	const ask: StepsAsk = {
		cap,
		last_watched: last,
		left_part_way: last !== null && (leftPartWay?.(kitsuId, last) ?? false),
		kitsu_id: kitsuId
	};
	const mode = modeOf?.(kitsuId) ?? null;
	if (mode !== null) ask.mode = mode;
	// With the video sources on, the copy the card's show was last served
	// in while the choice at that play stands; else the one chosen.
	return { ...ask, ...copyAsked(versionOf, kitsuId, mode) };
}

/** The asks for the Continue strip, by row id: one for each matched
 *  card, at its playable count else its show's count, raised past a
 *  gap and through the episodes held back as `stepsCap` reads its
 *  show's check ($lib/history/continue-held `continueCap`), then
 *  stopped at the show's aired count as `airingOf` knows it
 *  (`resumeCap`, the rule its click and the show page ask with). An
 *  unmatched card names no episode, so it asks nothing. */
export function continueAsks(
	rows: readonly HistoryEntry[],
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	counts: Record<string, number | undefined>,
	leftPartWay: (kitsuId: string, episode: number) => boolean,
	modeOf?: (kitsuId: string) => string | null,
	versionOf?: (kitsuId: string, mode: string | null) => string | null | undefined,
	airingOf?: (kitsuId: string) => AiringStatus | null,
	stepsCap?: (kitsuId: string, cap: number | null) => number | null
): Record<string, StepsAsk> {
	const asks: Record<string, StepsAsk> = {};
	for (const row of rows) {
		const match = matches[row.id];
		if (!match) continue;
		// Read as the row's own: a row's id is a key whatever it reads as.
		const count = Object.hasOwn(counts, row.id) ? (counts[row.id] ?? null) : null;
		asks[row.id] = continueAsk(
			row,
			match.id,
			resumeCap(
				count,
				match.episode_count ?? null,
				airingOf?.(match.id) ?? null,
				(cap) => stepsCapOf(stepsCap, match.id, cap) ?? cap
			),
			leftPartWay,
			modeOf,
			versionOf
		);
	}
	return asks;
}

/** The match a card draws with: `match`, but while `awaiting` the
 *  backend's answer to where it goes, none yet. */
export function drawnMatch<M>(
	match: M | null | undefined,
	awaiting: boolean
): M | null | undefined {
	return awaiting ? undefined : match;
}
