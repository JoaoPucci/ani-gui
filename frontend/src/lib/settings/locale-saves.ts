/**
 * The Settings page's language picks: each saved, then the app reloads
 * into it, once every write held back or still out has landed, within
 * the same bound as a close's. Only the latest pick, once saved,
 * reloads; one not saved is put back, and the error block says why
 * ($lib/settings/locale-picks). Order (save, then reload) is
 * load-bearing ($lib/settings/apply-locale).
 */

import type { Config } from '$lib/api';
import { applyLocale } from './apply-locale';
import { createLocalePicks } from './locale-picks';
import type { PageChanges } from './page-changes';

/** What the language picks are run with. */
export interface LocaleSavesDeps {
	changes: PageChanges;
	read(): Config | null;
	write(cfg: Config): void;
	/** The page holds `next`, saved at once; answers whether it landed. */
	persist(next: Config): Promise<boolean>;
	/** The language the last save the page saw land left stored. */
	stored(): string | undefined;
	/** Whether the page has been left. */
	left(): boolean;
	/** Wait for every write held back or still out. */
	drain(): Promise<void>;
	locale: {
		inUse(): string;
		known(locale: string): boolean;
		reload(locale: string): void;
	};
}

/** A language pick, made with `setLocale(locale)`. */
export function createLocaleSaves(deps: LocaleSavesDeps): (locale: string) => void {
	const picks = createLocalePicks({
		changes: deps.changes,
		inUse: deps.locale.inUse,
		stored: deps.stored,
		known: deps.locale.known,
		left: deps.left,
		// The language in use is the page's again: the select shows it,
		// and no later save carries a pick not saved.
		putBack: (locale) => {
			const cfg = deps.read();
			if (cfg) deps.write({ ...cfg, locale });
			deps.changes.drop('locale');
		}
	});
	return (locale) => {
		const cfg = deps.read();
		if (!cfg) return;
		const pick = picks.begin();
		void applyLocale(locale, cfg, {
			persist: (next) => pick.settle(deps.persist(next)),
			current: pick.current,
			drain: deps.drain,
			setRuntimeLocale: deps.locale.reload
		}).catch(() => {
			/* not saved: the error block already says so */
		});
	};
}
