/**
 * One read of the show page's episode grid. Stub.
 */

import type { Visit } from '$lib/navigation/visit';

/** The Kitsu pages a UI page reads. Stub. */
export function kitsuPagesForUiPage(
	uiPage: number,
	uiPageSize: number,
	kitsuPageSize: number
): number[] {
	void uiPage;
	void uiPageSize;
	void kitsuPageSize;
	return [];
}

/** What a settled read gives the grid. */
export interface EpisodePageLanding<E> {
	page: number;
	rows: E[];
	failed: boolean;
	reason: unknown;
}

/** What one read of the grid needs from the page. */
export interface EpisodePageRead<E> {
	uiPageSize: number;
	kitsuPageSize: number;
	visit: Pick<Visit, 'keep' | 'ended'>;
	readKitsuPage: (page: number) => Promise<E[]>;
	episodeNumber: (episode: E) => number;
	setLoading: (loading: boolean) => void;
	land: (landing: EpisodePageLanding<E>) => void;
	warm: (page: number) => void;
}

/** Read UI page `page` of the grid. Stub. */
export async function fetchEpisodePage<E>(page: number, read: EpisodePageRead<E>): Promise<void> {
	void page;
	void read;
}
