/**
 * The settings a page changed and has not yet seen saved. Every write
 * sends the whole settings file, so a write built from the page's own
 * copy sends that copy's every value, and one the page read before
 * another page saved puts that save back. A page's write is built at
 * its turn instead: the settings as the backend holds them then, with
 * this page's changes on top, as the page holds them now
 * ($lib/settings/write-chain). A change whose save failed stays the
 * page's, so the next write carries it.
 */

import type { Config } from '$lib/api';

export function createPageChanges() {
	return {
		/** Stub: the page went from `from` to `to`. */
		mark(from: Config, to: Config): void {
			void from;
			void to;
		},
		/** Stub: `key` is the page's no longer. */
		drop(key: keyof Config): void {
			void key;
		},
		/** Stub: the page's own copy, whole. */
		onto(stored: Config, page: Config): Config {
			void stored;
			return page;
		},
		/** Stub: a write of `sent` landed. */
		landed(sent: Config, page: Config): void {
			void sent;
			void page;
		}
	};
}

export type PageChanges = ReturnType<typeof createPageChanges>;
