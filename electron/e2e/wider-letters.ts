/**
 * Letters set wider across the whole page, as a face wider than the
 * app's would draw them.
 *
 * The app draws its text in the faces it ships, on every machine, so a
 * machine with wider fonts no longer widens anything; what a layout
 * still has to survive is a wider face, should the type ever change,
 * and a longer word than any measured. This stands in for that: every
 * tracking token of the type system ($lib/design/tokens.css) takes six
 * hundredths of an em more, wherever it is used and at that element's
 * own size, and the body takes six hundredths, which text that sets no
 * spacing of its own inherits. The sheet is the document's own, adopted,
 * so a page the app lands on later, and a placeholder replaced by its
 * page, are drawn wider too.
 *
 * Deliberately incomplete: a rule that sets its letter spacing as a
 * literal rather than through a token (a few dozen do, uppercase
 * eyebrows at 0.14em among them) keeps it, and its text is not widened.
 * A spec that relies on the stress for one element says so with
 * `widened`, which reads what the sheet added to that element.
 */
import type { Page } from '@playwright/test';

/** What the stress adds to every token and to the body, in em. */
export const WIDER_EM = 0.06;

/** The type system's tracking tokens. */
const TOKENS = ['--tracking-display', '--tracking-meta', '--tracking-micro'] as const;

/** Sets the page's letters wider, or back. */
export async function widerLetters(page: Page, wider: boolean): Promise<void> {
	await page.evaluate(
		({ wider, tokens, em }) => {
			const doc = document as Document & { widerLetters?: CSSStyleSheet };
			const sheet = (doc.widerLetters ??= new CSSStyleSheet());
			const others = document.adoptedStyleSheets.filter((s) => s !== sheet);
			if (!wider) {
				document.adoptedStyleSheets = others;
				return;
			}
			// Read the tokens as the app sets them, not as a previous call
			// widened them.
			document.adoptedStyleSheets = others;
			const root = getComputedStyle(document.documentElement);
			const decls = tokens.map((t) => {
				const v = root.getPropertyValue(t).trim();
				if (!v) throw new Error(`the page sets no ${t}`);
				return `${t}: calc(${v} + ${em}em) !important;`;
			});
			sheet.replaceSync(
				`:root { ${decls.join(' ')} } body { letter-spacing: ${em}em !important; }`
			);
			document.adoptedStyleSheets = [...others, sheet];
		},
		{ wider, tokens: [...TOKENS], em: WIDER_EM }
	);
}

/** What the stress added to the first element `selector` matches, in em
 *  of its own size: the spacing it is drawn with, against the spacing
 *  it has with the stress lifted (read in the same task, so nothing is
 *  drawn without it). 0 where the stress is off or did not reach it. */
export function widened(page: Page, selector: string): Promise<number> {
	return page.evaluate((selector) => {
		const doc = document as Document & { widerLetters?: CSSStyleSheet };
		const el = document.querySelector(selector);
		if (!el) throw new Error(`nothing matches ${selector}`);
		const spacing = () => Number.parseFloat(getComputedStyle(el).letterSpacing) || 0;
		const sheet = doc.widerLetters;
		if (!sheet || !document.adoptedStyleSheets.includes(sheet)) return 0;
		const on = spacing();
		sheet.disabled = true;
		const off = spacing();
		sheet.disabled = false;
		return (on - off) / Number.parseFloat(getComputedStyle(el).fontSize);
	}, selector);
}
