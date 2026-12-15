/**
 * The Settings page's language picks. A pick saves the language, then
 * reloads the page into it ($lib/settings/apply-locale). Picks can
 * overlap: a second one made while the first's write is out, a write
 * queued before a pick that carries it at its turn, a page closed with
 * the pick's write still out. This decides, once a pick's write has
 * landed or failed, whether the page reloads into it.
 */

import type { PageChanges } from './page-changes';

export function createLocalePicks(changes: PageChanges, putBack: () => void) {
	return {
		/** A pick whose write, `saving`, was just asked for, its change
		 *  already marked. Resolves when the page is to reload into it,
		 *  and rejects when not. Stub: as each pick did alone. */
		async pick(saving: Promise<boolean>): Promise<void> {
			void changes;
			if (await saving) return;
			putBack();
			throw new Error('the language was not saved');
		}
	};
}
