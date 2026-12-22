/**
 * The player's trail: Home › the show › the episode playing. The page
 * names itself with it ($lib/page-trail); a show of one video is not
 * called an episode.
 */

import { m } from '$lib/paraglide/messages';
import type { BreadcrumbSegment } from '$lib/breadcrumb';

export interface PlayTrailInput {
	/** Kitsu's title, null until the show's entry lands. */
	title: string | null;
	/** The show page's address. */
	showHref: string;
	/** The episode playing, as the page shows it. */
	episode: string;
	/** The show is one video. */
	single: boolean;
}

/** The player's trail for `input`. */
export function playTrail(input: PlayTrailInput): BreadcrumbSegment[] {
	return [
		{ label: m.breadcrumb_home(), href: '/' },
		{ label: input.title ?? m.breadcrumb_anime(), href: input.showHref, show: true },
		{ label: m.play_head_title_episode_prefix({ episode: input.episode }) }
	];
}
