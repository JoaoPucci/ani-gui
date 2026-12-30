// Capitals come from the text, never from a font's small capitals.
//
// Small capitals are a feature of the face, and many carry them for
// Latin letters and for no other script: Noto Sans and Noto Sans Mono
// are two, and machines drew the app in faces like them before it
// shipped its own. The faces it ships now draw its text, but a glyph
// they lack, or a face that fails to load, is still the machine's. A label styled
// `font-variant-caps: all-small-caps` then reads as small capitals in
// English and as plain lower-case in Russian, on the same machine, and
// on a face with no small capitals at all Chromium draws scaled-down
// capitals in their place, so the same label has three looks. A label
// that is to read as capitals asks for them with `text-transform`, which
// no face can decline. Its size is its line's, never a fraction of it
// in imitation of small capitals: that came to 8px on a 12px line
// (`tests/lint/type-floor.test.ts` and its e2e hold the floor).
//
// Held as constraints on the stylesheets and each component's style
// block, read by postcss and Svelte's own parser, compared as text:
//
// - no declaration of `font-variant-caps` but `normal`, none of
//   `font-variant` that names a caps value, and no `font-feature-settings`
//   (prefixed or not) that names a capitals feature (`smcp`, `c2sc`,
//   `pcap`, `c2pc`, `unic`, `titl`). Property and value are compared in
//   lower case, however they are written. A feature's tag means what it
//   says in lower case only, so a tag in capitals is refused though it
//   asks for nothing;
// - the two labels this was found on, an episode tile's "Not listed
//   yet" and "Airs Sep 28" on a show's page, declare
//   `text-transform: uppercase`.
//
// What it does not see, deliberately: a caps value reached through a
// custom property, the `font` shorthand, and styles set from markup (a
// `style` attribute or directive) or from script.
//
// `text-transform` follows the document's language where a language has
// casing rules of its own (Turkish and Greek are two). The document
// says which locale the session runs in (`$lib/settings/document-locale`
// sets `lang` on every page load), so a locale with such rules has its
// labels upper-cased by them.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import postcss from 'postcss';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const FRONTEND = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(FRONTEND, 'src');
const GENERATED = join(SRC, 'lib', 'paraglide');

const files = (readdirSync(SRC, { recursive: true }) as string[])
	.map((rel) => join(SRC, rel))
	.filter((path) => !path.startsWith(GENERATED));
const components = files.filter((path) => path.endsWith('.svelte'));
const stylesheets = files.filter((path) => path.endsWith('.css'));

function componentStyle(text: string, path: string): string | null {
	const ast = parse(text, { modern: true, filename: path });
	return ast.css ? ast.css.content.styles : null;
}

// Compared with the declaration lower-cased: CSS keywords, property
// names and feature tags here are all lower-case as registered.
const CAPS_VALUE =
	/(?<![\w-])(all-)?(small|petite)-caps(?![\w-])|(?<![\w-])(unicase|titling-caps)(?![\w-])/;
const CAPS_FEATURE = /(['"])(smcp|c2sc|pcap|c2pc|unic|titl)\1/;

/** The declarations in `css` that ask a face for its small capitals, as
 *  `file: selector { property: value }`. */
function fontCaps(path: string, css: string): string[] {
	const found: string[] = [];
	postcss.parse(css).walkDecls((decl) => {
		const prop = decl.prop.toLowerCase();
		const value = decl.value.toLowerCase();
		const asks =
			(prop === 'font-variant-caps' && value.trim() !== 'normal') ||
			(prop === 'font-variant' && CAPS_VALUE.test(value)) ||
			(/^(-[a-z]+-)?font-feature-settings$/.test(prop) && CAPS_FEATURE.test(value));
		if (!asks) return;
		const parent = decl.parent?.type === 'rule' ? (decl.parent as postcss.Rule).selector : '';
		const selector = parent.replace(/\s+/g, ' ');
		found.push(`${relative(SRC, path)}: ${selector} { ${decl.prop}: ${decl.value} }`);
	});
	return found;
}

describe("capitals are the text's, not a font's small capitals", () => {
	const styles = [
		...stylesheets.map((path) => ({ path, css: readFileSync(path, 'utf8') })),
		...components.flatMap((path) => {
			const css = componentStyle(readFileSync(path, 'utf8'), path);
			return css === null ? [] : [{ path, css }];
		})
	];

	it('found the components and the stylesheets', () => {
		// An empty walk must not read as a clean one.
		expect(components.length).toBeGreaterThan(20);
		expect(stylesheets.length).toBeGreaterThan(0);
	});

	it('asks no face for small capitals', () => {
		const found = styles.flatMap(({ path, css }) => fontCaps(path, css));
		expect(found, `small capitals asked of a font:\n${found.join('\n')}`).toEqual([]);
	});

	it("draws an episode tile's airing and not-listed labels in capitals of the text's own", () => {
		const path = join(SRC, 'routes', 'anime', '[id]', '+page.svelte');
		const css = componentStyle(readFileSync(path, 'utf8'), path);
		expect(css).not.toBeNull();
		const labels = ['.ep-unaired-label', '.ep-not-listed-label'];
		const transforms: Record<string, string[]> = Object.fromEntries(labels.map((l) => [l, []]));
		postcss.parse(css ?? '').walkRules((rule) => {
			const selectors = rule.selectors.map((s) => s.trim());
			rule.each((node) => {
				if (node.type !== 'decl' || node.prop !== 'text-transform') return;
				for (const label of labels) {
					if (selectors.includes(label)) transforms[label].push(node.value);
				}
			});
		});
		expect(transforms).toEqual({
			'.ep-unaired-label': ['uppercase'],
			'.ep-not-listed-label': ['uppercase']
		});
	});

	// As in the focus ring's lint: the sweep is run over fixtures, so a
	// clean tree is not the only thing it has ever seen.
	it('finds each way of asking, and lets the rest through', () => {
		const path = join(SRC, 'routes', '__fixture.svelte');
		const css = [
			'.a { font-variant-caps: all-small-caps; }',
			'.b { font-variant-caps: small-caps; }',
			'.c { font-variant: small-caps; }',
			'.d { font-variant: tabular-nums all-petite-caps; }',
			".e { font-feature-settings: 'tnum', 'smcp'; }",
			'.f { font-feature-settings: "c2sc" 1; }',
			'@media (min-width: 1px) { .g { font-variant-caps: unicase; } }',
			'.g2 { font-variant: SMALL-CAPS; }',
			'.g3 { FONT-VARIANT-CAPS: All-Small-Caps; }',
			".g4 { -webkit-font-feature-settings: 'smcp'; }",
			".g5 { font-feature-settings: 'titl'; }",
			'.h { font-variant-caps: normal; }',
			'.h2 { font-variant-caps: NORMAL; }',
			".h3 { --tile-font-feature-settings: 'smcp'; }",
			'.i { font-variant: tabular-nums; }',
			'.j { font-variant-numeric: tabular-nums; }',
			".k { font-feature-settings: 'tnum', 'zero'; }",
			'.l { text-transform: uppercase; }'
		].join('\n');
		expect(fontCaps(path, css).map((l) => l.slice(l.indexOf(': ') + 2, l.indexOf(' {')))).toEqual([
			'.a',
			'.b',
			'.c',
			'.d',
			'.e',
			'.f',
			'.g',
			'.g2',
			'.g3',
			'.g4',
			'.g5'
		]);
	});
});
