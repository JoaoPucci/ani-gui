/**
 * The Settings page's language picks. A pick saves the language, then
 * reloads the page into it ($lib/settings/apply-locale). Picks can
 * overlap: a second one made while the first's write is out, a write
 * queued before a pick that carries it at its turn, a page closed with
 * the pick's write still out. This decides, once a pick's write has
 * landed or failed, whether the page reloads into it.
 */

import type { PageChanges } from './page-changes';

/** What the picks are run with. */
export interface LocalePicksDeps {
	/** The page's changes not yet saved ($lib/settings/page-changes). */
	changes: PageChanges;
	/** The language the app is in. */
	inUse(): string;
	/** The language the last write the page saw land left stored, if
	 *  one has landed. */
	stored(): string | undefined;
	/** Whether the app has `locale`. */
	known(locale: string): boolean;
	/** Whether the Settings page has been left. */
	left(): boolean;
	/** Make `locale` the page's language, as stored: no longer one of
	 *  its changes. */
	putBack(locale: string): void;
}

export function createLocalePicks(deps: LocalePicksDeps) {
	const { changes } = deps;
	let latest = 0;
	return {
		/** A pick, its change already marked: `settle` takes its write,
		 *  `current` says whether it is still the latest pick. */
		begin() {
			const mine = ++latest;
			return {
				/** Resolves when the page is to reload into the pick, and
				 *  rejects when not. Only the latest pick reloads, or is put
				 *  back: a newer one answers for the language. A pick is saved
				 *  when its own write lands, or a landed write carried the
				 *  language as changed since the pick. One not saved is put
				 *  back: to the language stored, when an older pick saved one
				 *  the app has and the page is still open, and the page
				 *  reloads into it (it answers that language); otherwise to the
				 *  language in use, and the page stays. */
				async settle(saving: Promise<boolean>): Promise<string | void> {
					const at = changes.stampOf('locale');
					const ok = await saving;
					if (mine !== latest) throw new Error('a newer pick answers for the language');
					if (ok || changes.savedSince('locale', at)) return;
					// An older pick may have saved another language meanwhile:
					// the page, and the app, go to the one stored. A page left
					// meanwhile reloads nothing.
					const stored = deps.stored();
					if (
						!deps.left() &&
						stored !== undefined &&
						stored !== deps.inUse() &&
						deps.known(stored)
					) {
						deps.putBack(stored);
						return stored;
					}
					deps.putBack(deps.inUse());
					throw new Error('the language was not saved');
				},
				/** Whether no pick has been made since. */
				current: () => mine === latest
			};
		}
	};
}
