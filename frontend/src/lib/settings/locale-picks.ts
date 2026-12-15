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
	let latest = 0;
	return {
		/** A pick whose write, `saving`, was just asked for, its change
		 *  already marked. Resolves when the page is to reload into it,
		 *  and rejects when not. Only the latest pick reloads, or is put
		 *  back: a newer one answers for the language. A pick is saved
		 *  when its own write lands, or a landed write carried the
		 *  language as changed since the pick. One not saved is put back,
		 *  `putBack` making the language in use the page's again. */
		async pick(saving: Promise<boolean>): Promise<void> {
			const mine = ++latest;
			const at = changes.stampOf('locale');
			const ok = await saving;
			if (mine !== latest) throw new Error('a newer pick answers for the language');
			if (ok || changes.savedSince('locale', at)) return;
			putBack();
			throw new Error('the language was not saved');
		}
	};
}
