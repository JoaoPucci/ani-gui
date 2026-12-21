/**
 * The look a jump takes in Kitsu's list for an episode past the ones the
 * page knows of, before it turns or is refused: the pages of the list the
 * episode's own grid page reads, then what $lib/detail/beyond-page adds,
 * within its limit. The jump box's limits then go by what was read.
 */

import { pageBeyond } from './beyond-page';
import { BeyondReads } from './beyond-reads';
import { kitsuPagesForUiPage } from './episode-page-fetch';
import { lastKnown, type PagerList } from './listed-reach';
import { pageOf } from './listed-rows';

export class JumpLook {
	#page = 1;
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
		const list = this.#list();
		this.end();
		if (episode <= lastKnown(list)) return;
		this.#page = pageOf(list, episode);
		const own = kitsuPagesForUiPage(this.#page, list.pageSize, list.kitsuPageSize);
		const unread = own.filter((page) => !list.read.has(page));
		await this.#reads.open(Promise.all(unread.map((page) => this.#read(page))));
	}

	/** The viewer turned the page, or left. */
	end(): void {
		this.#reads.end();
	}
}
