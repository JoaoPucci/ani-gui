/**
 * The document's own word for the language it is in.
 *
 * `src/app.html` is one file for every locale, so its `<html>` carries
 * no `lang` and no `dir`: both are set here, from the locale the
 * session runs in. A screen reader picks its voice by `lang`; the
 * engine picks hyphenation, capitals (`text-transform`) and, for some
 * scripts, the font by it. `dir` comes from the locale too rather than
 * being written as `ltr`: every locale the app ships reads left to
 * right, and one that does not would get the right attribute from here
 * without this being touched (the layout would still be its own work).
 *
 * `hooks.client.ts` calls this once per page load, after it has pinned
 * Paraglide to config.toml's locale and before any route renders.
 * Changing the language in Settings reloads the page
 * (`$lib/settings/apply-locale`), which runs the hook again, so this is
 * the only place either attribute is written.
 */
export interface DocumentLocaleDeps {
	/** The document's root element, `<html>`. */
	root: { lang: string; dir: string };
	/** The locale the session runs in (Paraglide's `getLocale`). */
	getLocale: () => string;
	/** The direction `locale` is written in (Paraglide's
	 *  `getTextDirection`). */
	getTextDirection: (locale: string) => 'ltr' | 'rtl';
}

export function applyDocumentLocale(deps: DocumentLocaleDeps): void {
	let locale: string;
	try {
		locale = deps.getLocale();
	} catch {
		// No strategy resolved a locale: the document claims none, which
		// is truer than claiming one.
		return;
	}
	deps.root.lang = locale;
	deps.root.dir = deps.getTextDirection(locale);
}
