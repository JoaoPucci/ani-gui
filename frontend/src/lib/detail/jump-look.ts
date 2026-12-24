/**
 * The look a jump takes in Kitsu's list for an episode past the ones the
 * page knows of, before it turns or is refused: the pages of the list the
 * episode's own grid page reads, then what $lib/detail/beyond-page adds,
 * within its limit. The jump box's limits then go by what was read
 * (`jumpMax`), as does the total the strip names (`namedTotal`).
 */

import { pageBeyond } from './beyond-page';
import { BeyondReads } from './beyond-reads';
import { kitsuPagesForUiPage } from './episode-page-fetch';
import { lastKnown, type PagerList } from './listed-reach';
import { pageOf } from './listed-rows';

/** The box's own limit where nothing counts the show. */
export const MOST_EPISODES = 9999;

/** The episode the box's text asks for, or null where the box refuses it
 *  whatever the list holds. */
export function askedEpisode(text: string | number | null | undefined): number | null {
	const n = Number(text);
	return Number.isInteger(n) && n >= 1 && n <= MOST_EPISODES ? n : null;
}

/** The count the strip names as the show's: Kitsu's, while no episode
 *  known (`lastSeen`) runs past it; else none. */
export function namedTotal(count: number | null | undefined, lastSeen: number): number | null {
	return count && lastSeen <= count ? count : null;
}

/** The jump box's upper limit: Kitsu's count, or the last episode known
 *  past it; the box's own limit where nothing counts the show. */
export function jumpMax(count: number | null | undefined, lastSeen: number): number {
	return count ? Math.max(count, lastSeen) : MOST_EPISODES;
}

export class JumpLook {
	#page = 1;
	#own = new AbortController();
	#list: () => PagerList;
	#read: (page: number, signal?: AbortSignal) => Promise<unknown>;
	#reads: BeyondReads;

	/** `list`: what was read so far. `read`: reads a page of it. */
	constructor(
		list: () => PagerList,
		read: (page: number, signal?: AbortSignal) => Promise<unknown>
	) {
		this.#list = list;
		this.#read = read;
		this.#reads = new BeyondReads(() => pageBeyond(list(), this.#page), read);
	}

	/** Settles once `episode` was looked for, or is known already. Never
	 *  does for a look another one, or `end`, took over from. */
	async find(episode: number): Promise<void> {
		// Its own signal first: a look that throws is over, not dropped.
		this.end();
		this.#own = new AbortController();
		const { signal } = this.#own;
		const list = this.#list();
		if (episode <= lastKnown(list)) return;
		this.#page = pageOf(list, episode);
		const own = kitsuPagesForUiPage(this.#page, list.pageSize, list.kitsuPageSize);
		const unread = own.filter((page) => !list.read.has(page));
		await this.#reads.open(Promise.all(unread.map((page) => this.#read(page, signal))));
	}

	/** Aborted once the look last started ends unfinished. */
	get signal(): AbortSignal {
		return this.#own.signal;
	}

	/** The viewer turned the page, typed another number, or left. */
	end(): void {
		this.#own.abort();
		this.#reads.end();
	}
}
