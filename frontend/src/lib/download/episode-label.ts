/**
 * Which episode label a download names: the one the download bar
 * shows beside the title when it is alone, and the one each row of
 * the downloads panel shows. Both read it from here, so the two pick
 * the same form for the same download.
 *
 * Pure, like `bar-label.ts`: the components pick the message.
 */

import { rangeProgress, type RangeProgressItem } from './range-progress';

/** The fields of a download row this reads. */
export interface EpisodeLabelItem extends RangeProgressItem {
	/** The show is one video. */
	single?: boolean;
}

export type EpisodeLabel =
	/** A show of one video, named by its title alone. */
	| { kind: 'video' }
	/** One episode: "Ep 5". */
	| { kind: 'single'; episode: string }
	/** A range from episode 1, under way: "Ep 5 of 12". */
	| { kind: 'range-progress'; currentEp: number; total: number }
	/** A range from a later episode, under way: "Ep 5 (2 of 3)". */
	| { kind: 'range-place'; episode: number; position: number; total: number }
	/** A range that has not named an episode yet: "Eps 4-6". */
	| { kind: 'range-static'; episode: string };

export function episodeLabel(item: EpisodeLabelItem): EpisodeLabel {
	if (item.single === true) return { kind: 'video' };
	const progress = rangeProgress(item);
	// A range from episode 1 names the episode alone against the
	// range's size, since the episode is its place; any other, the
	// episode and its place.
	if (progress?.startsAtOne) {
		return { kind: 'range-progress', currentEp: progress.episode, total: progress.total };
	}
	if (progress) {
		return {
			kind: 'range-place',
			episode: progress.episode,
			position: progress.position,
			total: progress.total
		};
	}
	if (item.rangeTotal) return { kind: 'range-static', episode: item.episode };
	return { kind: 'single', episode: item.episode };
}
