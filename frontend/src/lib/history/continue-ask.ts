/**
 * What a Continue card asks the backend about where its click goes
 * (`POST /api/availability/steps`): the row's episode as the history
 * reads it, the cap the card draws with and whether that episode was
 * left part-way. The answer — on to the next episode, the last one
 * again at the cap, back to one left part-way — is the backend's
 * (offer/steps.rs), the same rule the show page's Play follows.
 */
import type { HistoryEntry, KitsuAnimeRef } from '$lib/api';
import type { StepsAsk } from '$lib/availability/steps';
import { parseHistoryEpisode } from '$lib/play/episode-number';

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
	versionOf?: (kitsuId: string) => string | null | undefined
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
	// The copy the card's play names: a copy other than the numbered
	// one is stepped as without the files the sources keep.
	const version = versionOf?.(kitsuId) ?? null;
	if (version !== null) ask.version = version;
	return ask;
}

/** The asks for the Continue strip, by row id: one for each matched
 *  card, at its playable count else its show's count. An unmatched
 *  card names no episode, so it asks nothing. */
export function continueAsks(
	rows: readonly HistoryEntry[],
	matches: Record<string, KitsuAnimeRef | null | undefined>,
	counts: Record<string, number | undefined>,
	leftPartWay: (kitsuId: string, episode: number) => boolean,
	modeOf?: (kitsuId: string) => string | null,
	versionOf?: (kitsuId: string) => string | null | undefined
): Record<string, StepsAsk> {
	const asks: Record<string, StepsAsk> = {};
	for (const row of rows) {
		const match = matches[row.id];
		if (!match) continue;
		asks[row.id] = continueAsk(
			row,
			match.id,
			counts[row.id] ?? match.episode_count ?? null,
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
