/**
 * DownloadBar adaptive-label helper.
 *
 * Pure data shape — returns a discriminated union the Svelte
 * template switches on to pick the matching Paraglide message.
 * Keeping the i18n call site in the component means this helper
 * has zero dependencies and stays unit-testable.
 *
 * See `bar-label.test.ts` for the exhaustive expected outputs.
 */

import type { DownloadStatus } from './store.svelte';
import { episodeLabel } from './episode-label';

export interface DownloadBarItem {
	title: string;
	/** Episode argument as sent to the backend — `"5"` for single,
	 *  `"5-12"` for range. */
	episode: string;
	rangeTotal: number | null;
	currentEp: number | null;
	/** Where the download stands; a row that carries none counts as
	 *  running. */
	status?: DownloadStatus;
	/** The show is one video. */
	single?: boolean;
}

export type DownloadBarLabel =
	| { kind: 'single'; title: string; episode: string }
	| { kind: 'video'; title: string }
	| { kind: 'single-range-progress'; title: string; currentEp: number; total: number }
	| {
			kind: 'single-range-place';
			title: string;
			episode: number;
			position: number;
			total: number;
	  }
	| { kind: 'single-range-static'; title: string; episode: string }
	| { kind: 'multi'; episodeCount: number }
	| { kind: 'multi-queued'; episodeCount: number; queued: number };

export function formatDownloadBarLabel(items: DownloadBarItem[]): DownloadBarLabel | null {
	if (items.length === 0) return null;
	// Downloads waiting for a slot are counted apart: the running ones
	// by their episodes, the queued ones as downloads.
	const queued = items.filter((it) => it.status === 'queued').length;
	if (queued > 0) {
		const running = items.filter((it) => it.status !== 'queued');
		const episodeCount = running.reduce((sum, it) => sum + (it.rangeTotal ?? 1), 0);
		return { kind: 'multi-queued', episodeCount, queued };
	}
	if (items.length === 1) {
		const it = items[0];
		const ep = episodeLabel(it);
		switch (ep.kind) {
			case 'video':
				return { kind: 'video', title: it.title };
			case 'single':
				return { kind: 'single', title: it.title, episode: ep.episode };
			case 'range-progress':
				return {
					kind: 'single-range-progress',
					title: it.title,
					currentEp: ep.currentEp,
					total: ep.total
				};
			case 'range-place':
				return {
					kind: 'single-range-place',
					title: it.title,
					episode: ep.episode,
					position: ep.position,
					total: ep.total
				};
			case 'range-static':
				return { kind: 'single-range-static', title: it.title, episode: ep.episode };
			default: {
				// A form added to episode-label fails to compile here,
				// rather than falling through to the count of many.
				const unhandled: never = ep;
				return unhandled;
			}
		}
	}
	const episodeCount = items.reduce((sum, it) => sum + (it.rangeTotal ?? 1), 0);
	return { kind: 'multi', episodeCount };
}
