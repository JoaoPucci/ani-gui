/**
 * Settling a play nobody holds the promise of. The show page starts a
 * play from a click, a recheck that cleared, or a press, and the play
 * may hold the page's overlay: a step that throws would otherwise
 * leave the overlay up and say nothing. The page passes in what it
 * owns, and stays an adapter.
 */

import { settleOnThrow } from '$lib/settle-on-throw';

/** What the page owns for a play. */
export interface PlaySettlePage {
	/** Take the overlay down. */
	letGo(): void;
	/** Whether the viewer is still on the visit the play was for. */
	isCurrent(): boolean;
	/** Show the play's failure for `episode`. */
	showFailure(episode: number, message: string): void;
	/** The failure copy for a throw, worded without a lookup. */
	word(thrown: unknown): string;
}

/** Run the play of `episode`. When it throws, before or after its first
 *  await, take the overlay down and, while the viewer is still on the
 *  visit, show the play's failure. Logged once; never rejects. */
export function settlePlay(
	episode: number,
	play: () => unknown,
	page: PlaySettlePage
): Promise<void> {
	return settleOnThrow('show page: the play could not be settled', play, (thrown) => {
		page.letGo();
		if (page.isCurrent()) page.showFailure(episode, page.word(thrown));
	});
}

/** The failure worded by `lookup`, or, when the lookup throws, by
 *  `plain`: a play's own failure is said even when the lookup that adds
 *  to its copy breaks. The lookup's throw is logged; never rejects
 *  unless `plain` throws. Every failure worded with the other audio's
 *  answer goes through it: plays, episode switches, Continue, launches
 *  in another player, downloads. */
export async function wordedOrPlain(
	lookup: () => Promise<string>,
	plain: () => string
): Promise<string> {
	try {
		return await lookup();
	} catch (again) {
		console.error('the failure could not be worded with the other audio:', again);
		return plain();
	}
}
