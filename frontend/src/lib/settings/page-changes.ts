/**
 * The settings a page changed and has not yet seen saved. Every write
 * sends the whole settings file, so a write built from the page's own
 * copy sends that copy's every value, and one the page read before
 * another page saved puts that save back. A page's write is built at
 * its turn instead: the settings as the backend holds them then, with
 * this page's changes on top, as the page holds them now
 * ($lib/settings/write-chain). A change whose save failed stays the
 * page's while it is open, so its next write carries it. Once the page
 * closes it is not: a write the page left behind would otherwise put
 * it back over what another page saved since.
 */

import type { Config } from '$lib/api';

/** Whether two values of a setting are the same. Settings are plain
 *  values and lists, so their JSON says. */
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createPageChanges() {
	/** Each changed setting, with the stamp of its last change. */
	const keys = new Map<keyof Config, number>();
	/** The changes whose write failed. */
	const failedKeys = new Set<keyof Config>();
	/** Each setting a landed write saved, with the stamp of the change
	 *  it carried. */
	const saved = new Map<keyof Config, number>();
	let stamped = 0;
	let closed = false;
	const forget = (key: keyof Config) => {
		keys.delete(key);
		failedKeys.delete(key);
	};
	return {
		/** The page went from `from` to `to`: what differs is its change. */
		mark(from: Config, to: Config): void {
			for (const key of Object.keys(to) as (keyof Config)[]) {
				if (same(from[key], to[key])) continue;
				keys.set(key, ++stamped);
				failedKeys.delete(key);
			}
		},
		/** `key` is the page's no longer: it holds what is stored again. */
		drop(key: keyof Config): void {
			forget(key);
		},
		/** `stored` with the page's changes on top, as `page` holds them. */
		onto(stored: Config, page: Config): Config {
			const next: Record<string, unknown> = { ...stored };
			for (const key of keys.keys()) next[key] = page[key];
			return next as unknown as Config;
		},
		/** A write of `sent` landed: each change it carried as `page`
		 *  still holds it is saved, and the page's no longer. */
		landed(sent: Config, page: Config): void {
			for (const [key, stamp] of [...keys]) {
				if (!same(sent[key], page[key])) continue;
				saved.set(key, stamp);
				forget(key);
			}
		},
		/** Where the page's changes stand: a write takes it as it is
		 *  built, to say which changes it carried. */
		stamp(): number {
			return stamped;
		},
		/** The write that carried every change made up to `at` failed.
		 *  While the page is open they stay its, for its next write to
		 *  carry. A closed page drops them at once. */
		failed(at: number): void {
			for (const [key, stamp] of [...keys]) {
				if (stamp > at) continue;
				if (closed) forget(key);
				else failedKeys.add(key);
			}
		},
		/** The stamp of `key`'s last change, or where the changes stand
		 *  when it has none. */
		stampOf(key: keyof Config): number {
			return keys.get(key) ?? stamped;
		},
		/** Whether a write that landed carried `key` as changed at `at` or
		 *  later. A drop, or a close, saves nothing. */
		savedSince(key: keyof Config, at: number): boolean {
			return (saved.get(key) ?? -1) >= at;
		},
		/** Whether `key` is still one of the page's changes: changed, and
		 *  no write carrying it as the page holds it has landed. */
		has(key: keyof Config): boolean {
			return keys.has(key);
		},
		/** The page closed: a change whose save failed goes with it, so a
		 *  write it left behind sends only what is still to be saved, and
		 *  never puts back a value another page saved since. */
		close(): void {
			closed = true;
			for (const key of [...failedKeys]) forget(key);
		}
	};
}

export type PageChanges = ReturnType<typeof createPageChanges>;
