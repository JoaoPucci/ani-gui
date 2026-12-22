/**
 * The player's trail: Home › the show › the episode playing. The page
 * names itself with it ($lib/page-trail). A show of one video ends at
 * the show: it has no episode to name.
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
	const trail: BreadcrumbSegment[] = [
		{ label: m.breadcrumb_home(), href: '/' },
		{ label: input.title ?? m.breadcrumb_anime(), href: input.showHref, show: true }
	];
	if (input.single) return trail;
	return [...trail, { label: m.play_head_title_episode_prefix({ episode: input.episode }) }];
}
