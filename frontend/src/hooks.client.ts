import { setLocale, getLocale, getTextDirection, locales } from '$lib/paraglide/runtime';
import { bootLocaleFromConfig } from '$lib/settings/boot-locale';
import { applyDocumentLocale } from '$lib/settings/document-locale';

// Pins the session's locale to config.toml's before the first render,
// then tells the document which language that is. The decisions are
// `bootLocaleFromConfig`'s and `applyDocumentLocale`'s (unit-tested
// there); this file only wires them to the preload bridge, Paraglide
// and the document, since SvelteKit runs `hooks.client.ts` once at
// module init, ahead of any route module. The wiring sits in a
// function rather than at module scope so its one branch is measured
// by the CRAP gate.
function bootLocale(): void {
	if (typeof window === 'undefined') return;
	const aniGui = (window as unknown as { aniGui?: { getConfigLocale?: () => string | null } })
		.aniGui;
	bootLocaleFromConfig({
		readConfigLocale: () => aniGui?.getConfigLocale?.(),
		locales,
		getLocale,
		setLocale: (locale) => setLocale(locale as (typeof locales)[number], { reload: false })
	});
	// After the pin, so the document names the locale the session ended
	// up in: config.toml's, or the one Paraglide resolved without it.
	applyDocumentLocale({ root: document.documentElement, getLocale, getTextDirection });
}

bootLocale();

/** SvelteKit runs this once, before the first render, and waits for it. */
export async function init(): Promise<void> {}
