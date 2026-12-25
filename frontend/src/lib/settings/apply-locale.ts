import type { Config } from '$lib/api';

/**
 * Persist + runtime-flip a locale change from the Settings page.
 *
 * Order is load-bearing: config goes through `persist` FIRST,
 * then the runtime call flips Paraglide (which writes
 * `localStorage[PARAGLIDE_LOCALE]` and triggers the page reload).
 * If we flipped the runtime first, a mid-flush close would leave
 * localStorage holding the new value but config still on the old
 * one — and the preload's "config wins" policy would silently
 * revert the user's pick on the next launch (the bug this whole
 * `i18n-config-authoritative` change exists to fix).
 *
 * Returns a Promise so callers can `await` to chain UI
 * reactivity (toast, etc.) after both writes complete.
 */
export interface ApplyLocaleDeps {
	/** Saves `cfg`. May answer another language to reload into, when
	 *  that is the one stored. */
	persist: (cfg: Config) => Promise<string | void>;
	/** Every write held back or still out lands, or its bound passes:
	 *  the reload that follows ends the page, and a write not yet sent
	 *  with it ($lib/settings/pending-writes). */
	drain?: () => Promise<void>;
	/** Whether the pick is still the one to reload into, asked once the
	 *  writes have drained, just before the reload. */
	current?: () => boolean;
	setRuntimeLocale: (l: string) => void;
}

export async function applyLocale(
	newLocale: string,
	cfg: Config,
	deps: ApplyLocaleDeps
): Promise<void> {
	const into = (await deps.persist({ ...cfg, locale: newLocale })) || newLocale;
	await deps.drain?.();
	// A newer pick made while the writes drained answers for the
	// language: this one no longer reloads.
	if (deps.current && !deps.current()) return;
	deps.setRuntimeLocale(into);
}
