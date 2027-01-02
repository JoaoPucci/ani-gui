import { setLocale, getLocale, getTextDirection, locales } from '$lib/paraglide/runtime';
import { bootLocaleFromConfig } from '$lib/settings/boot-locale';
import { applyDocumentLocale } from '$lib/settings/document-locale';
import { loadFaces } from '$lib/design/load-faces';
// The app's stylesheet, which declares the faces `init` loads. Brought
// here and not left to the root layout alone: the layout loads after
// `init` has run, so the faces would not be declared when it walks
// them, and the first page would be laid out in the fallback faces.
import '$lib/design/tokens.css';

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
		// Paraglide's setLocale returns a promise only through a custom
		// strategy, and the project declares none: the call is
		// synchronous.
		setLocale: (locale) => void setLocale(locale as (typeof locales)[number], { reload: false })
	});
	// After the pin, so the document names the locale the session ended
	// up in: config.toml's, or the one Paraglide resolved without it.
	applyDocumentLocale({ root: document.documentElement, getLocale, getTextDirection });
}

bootLocale();

/** The longest the first render waits for the app's faces: Chromium's
 *  own longest hold on text for a face that has not arrived (3 s, for
 *  `font-display: block` or `auto`; these faces are `swap`). */
const FACES_BOUND_MS = 3000;

/** SvelteKit runs this once, before the first render, and waits for it:
 *  the first layout is drawn in the faces the app ships
 *  ($lib/design/load-faces). */
export async function init(): Promise<void> {
	await loadFaces(document.fonts, FACES_BOUND_MS);
}
