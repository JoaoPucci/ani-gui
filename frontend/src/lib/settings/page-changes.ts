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

/** Whether two values of a setting are the same. Settings are plain
 *  values and lists, so their JSON says. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createPageChanges() {
	const keys = new Set<keyof Config>();
	return {
		/** The page went from `from` to `to`: what differs is its change. */
		mark(from: Config, to: Config): void {
			for (const key of Object.keys(to) as (keyof Config)[]) {
				if (!same(from[key], to[key])) keys.add(key);
			}
		},
		/** `key` is the page's no longer: it holds what is stored again. */
		drop(key: keyof Config): void {
			keys.delete(key);
		},
		/** `stored` with the page's changes on top, as `page` holds them. */
		onto(stored: Config, page: Config): Config {
			const next: Record<string, unknown> = { ...stored };
			for (const key of keys) next[key] = page[key];
			return next as unknown as Config;
		},
		/** A write of `sent` landed: each change it carried as `page`
		 *  still holds it is saved, and the page's no longer. */
		landed(sent: Config, page: Config): void {
			for (const key of [...keys]) if (same(sent[key], page[key])) keys.delete(key);
		},
		/** Where the page's changes stand: a write takes it as it is
		 *  built, to say which changes it carried. Stub. */
		stamp(): number {
			return 0;
		},
		/** The write that carried every change made up to `at` failed.
		 *  Stub. */
		failed(at: number): void {
			void at;
		},
		/** The page closed. Stub. */
		close(): void {}
	};
}

export type PageChanges = ReturnType<typeof createPageChanges>;
