// A control that draws its own focus outline turns the app's ring off.
//
// Every focused control gets the app's ring: `:focus-visible` in
// `src/lib/design/tokens.css` sets `box-shadow: var(--ring)` on it. A
// control that draws a focus outline of its own and leaves that shadow
// in place can show two rings, the outline over the app's. So a style
// rule that styles a focused element (`:focus-visible` in the last
// compound of its selector, directly or inside `:is()`, `:where()` or
// Svelte's `:global()`) and draws an outline must also set `box-shadow`
// in the same rule, to a value that does not name the app's ring (its
// text does not contain `--ring`). An outline drawn in an at-rule's
// block nested in the rule needs the shadow set in that block or in
// one around it.
//
// The rule is conservative: a control whose own resting rule sets a
// shadow already outranks the app's ring, and is held to it anyway, so
// a shadow added under the mouse cannot bring a second ring back.
//
// Held by parsers and syntactic constraints, never by reading what a
// value means: postcss reads every stylesheet under `src/` and every
// component's `<style>` (found by Svelte's compiler), and Svelte's CSS
// parser reads each selector. Declaration values are compared as
// text: an `outline` or `outline-style` written as anything but
// `none` or `0` counts as drawing an outline, whatever it would draw
// (a `transparent` outline, one with no line style, `inherit`), and a
// `box-shadow` counts unless its text contains `--ring`. Property
// names, pseudo-classes and the two values that turn an outline off are
// compared in lower case, however they are written. A custom property's
// name is compared as written, since `--ring` and `--RING` are two.
//
// What it does not see, deliberately:
//
// - A ring drawn by a rule whose selector does not put `:focus-visible`
//   on the element it styles (`:focus`, `:focus-within`, a descendant
//   of a focused element), a shadow the control sets in another rule,
//   and styles set from script or an inline style. The third part
//   below reads `:focus`, `:focus-within` and `:has()` too; a
//   descendant's ring stays the e2e's.
// - A shadow that sets the app's ring again through another custom
//   property, or by writing its value out.
// - A second `box-shadow` that names the app's ring after one that
//   turned it off, in the rule or in a block nested in it: one shadow
//   that does not name the ring counts for the rule and what it nests.
// - The outline longhands other than `outline-style`: a rule that sets
//   only `outline-width`, `outline-color` or `outline-offset`, on a
//   control whose resting rule sets the style.
//
// Whether a control shows its ring once and whole on screen is the
// Electron e2e's (`electron/e2e/focus-rings.ts` and the specs that run
// its walks).
//
// The ring is the app's colour, never a show's.
//
// A show's page and the player set `--accent` to the show's colour, and
// everything under them that names `--accent` follows it. The ring does
// not: `--ring` and `--ring-inset` are declared once, on `:root`, in the
// palette's ink blue, so every scope inherits the same ring. A control
// that draws a ring of its own in `var(--accent)` breaks that on every
// page that sets the accent. Held the same way, by parsers and text:
//
// - `--ring` and `--ring-inset` are declared in `tokens.css` under
//   `:root` and nowhere else, and name no `--accent`.
// - Outside a style block, no component or module writes either name
//   but to read it (`var(--ring)`): not in a `style:` directive, a
//   `style` attribute, a string handed to `setProperty`, or a comment.
//   A comment is refused with the rest because telling one from code is
//   reading the source, which this does not do.
// - A rule that styles an element for focus names `--accent` in no
//   `outline` or `border` declaration, longhands included, and in a
//   `box-shadow` only beside the app's ring (the text also contains
//   `--ring`): a glow under the ring, not a ring. Declarations inside
//   an at-rule's block nested in the rule (`@media`, `@supports`,
//   `@container`) count as the rule's. "For focus" is wider here than
//   in the first part: the last compound of the selector names
//   `:focus-visible`, `:focus` or `:focus-within`, or a `:has()` that
//   names one of them anywhere inside it (the pill around a focused
//   field), directly or inside `:is()`, `:where()` or `:global()`.
//
// `--accent` means that property alone: `--accent-ink` and the other
// palette colours are fixed, and a ring drawn in one is not a show's.
//
// What this part does not see, deliberately: an edge drawn on an
// element inside or beside the focused one (a card's poster, a
// switch's track); a style rule nested inside a
// focused one (no file nests one today); the show's colour reached
// through another custom property or `currentColor`; a second ring in
// the accent written after the app's in one `box-shadow`; a ring's name
// put together in script (`'--' + 'ring'`); a ring registered with
// `@property`; the document shell (`src/app.html`), which is neither a
// component nor a stylesheet; and any other style set from script. Nor
// does it ask a control's resting edge to leave the show's colour: the
// guess note's first answer and the skip button keep theirs inside the
// app's ring. The e2e reads the colour each walked
// control really draws.
//
// The app's ring is the only ring.
//
// A control used to be free to draw a ring of its own in a fixed
// colour (the brand's on the update badge, a toast's kind on its
// buttons, bone on a watch-order tile), so long as it turned the app's
// off. It no longer is: every focus ring is the app's. Held the same
// way, on every rule that styles an element for focus, in the wider
// sense above:
//
// - It draws no outline: `outline` and `outline-style` are written
//   `none` or `0`, or not at all. Inside a block of
//   `@media (forced-colors: active)`, around the rule or nested in it,
//   an outline is the ring (a forced-colours theme drops every
//   shadow), and its text must contain `CanvasText`.
// - Its `box-shadow` is written `none`, or reads the app's ring
//   (`var(--ring)` or `var(--ring-inset)` in its text), alone or with
//   more shadows beside it.
//
// The launch splash is a page of its own (`electron/splash/splash.css`)
// and cannot read the tokens. It is held to this part too, and to
// carrying the app's ring as a copy: it declares `--ring` and the two
// colours the ring reads under the tokens' names, each once, with the
// tokens' text. No other stylesheet outside `src/` is read.
//
// What this part does not see, deliberately:
//
// - A ring on an element inside or beside the focused one, which no
//   selector's last compound names as focused (a card's poster, a
//   switch's track; a window button's chip is seen, being a
//   pseudo-element of the focused button).
// - A rule nested inside a focused one (`.x:focus-visible { &.on { … } }`):
//   only the declarations a focus rule holds itself, or holds inside a
//   conditional block, are read.
// - A ring that reaches a focus rule through a custom property of its
//   own: a property set on focus and read at rest
//   (`.x { box-shadow: var(--halo, none) } .x:focus-visible { --halo: … }`).
//   A `box-shadow` on a focus rule that reads another property and
//   not the ring's is refused; this is the other way round. One that
//   reads both (`var(--ring), var(--halo)`) passes. So does
//   `--ring-forced` set on a focus rule to an outline of a control's
//   own: the tokens' forced-colours rule reads it.
// - `-webkit-box-shadow`, the old name Chromium still honours.
// - An outline built from `outline-width`, `outline-color` or
//   `outline-offset` on a focus rule, over an `outline-style` set at
//   rest.
// - A border that changes colour on focus, in any colour but the
//   show's (the part above holds that one), and a `filter`'s
//   drop-shadow.
// - A second ring written after the app's in one `box-shadow`, or a
//   glow that is not the app's beside it.
// - Inside a forced-colours block, an `outline: none` that takes the
//   theme's ring away.
// - Focus named inside `:not()`, `:nth-child(… of …)` or `:host()`
//   (`:has()`, `:is()`, `:where()` and `:global()` are read), and a
//   pseudo-class's name written with an escape (`:focus\-visible`).
// - Whether a media query's text really means a forced-colours theme
//   (it is matched as text: `forced-colors` then `active` inside one
//   pair of brackets).
// - A ring an animation's keyframes draw, and anything set from script.
//
// The e2e reads the colour of every ring a walked control shows,
// wherever it is drawn.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import postcss from 'postcss';
import { parse, parseCss } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const FRONTEND = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(FRONTEND, 'src');
const GENERATED = join(SRC, 'lib', 'paraglide');

const files = (readdirSync(SRC, { recursive: true }) as string[])
	.map((rel) => join(SRC, rel))
	.filter((path) => !path.startsWith(GENERATED));
const components = files.filter((path) => path.endsWith('.svelte'));
const stylesheets = files.filter((path) => path.endsWith('.css'));

/** The two values that turn an outline off, in lower case. Anything else
 *  written for `outline` or `outline-style` counts as drawing one: the
 *  check compares the value's text, it does not read what it means. */
const OFF = new Set(['none', '0']);

type Simple = { type: string; name?: string; args?: { children: Complex[] } | null };
type Complex = { children: { selectors: Simple[] }[] };

/** Whether a compound selector puts `:focus-visible` on its element. */
function focusedCompound(selectors: Simple[]): boolean {
	return selectors.some(
		(s) =>
			s.type === 'PseudoClassSelector' &&
			(s.name === 'focus-visible' ||
				((s.name === 'is' || s.name === 'where' || s.name === 'global') &&
					(s.args?.children ?? []).some(styledFocused)))
	);
}

/** Whether a complex selector styles a focused element: its last
 *  compound names `:focus-visible`. */
function styledFocused(complex: Complex): boolean {
	const last = complex.children.at(-1);
	return last ? focusedCompound(last.selectors) : false;
}

/** Whether any selector in a rule's list styles a focused element. */
function stylesFocused(selector: string): boolean {
	const sheet = parseCss(`${selector} {}`) as unknown as {
		children: { prelude: { children: Complex[] } }[];
	};
	return sheet.children.some((rule) => rule.prelude.children.some(styledFocused));
}

/** The pseudo-classes that say an element has focus, or holds it. */
const FOCUS = new Set(['focus', 'focus-visible', 'focus-within']);

/** Whether a complex selector names focus anywhere in it: on any of its
 *  compounds, or inside a `:has()`, `:is()`, `:where()` or `:global()`
 *  on one of them. `:not()` is not read: what it names is not focused. */
function namesFocus(complex: Complex): boolean {
	return complex.children.some((compound) =>
		compound.selectors.some(
			(s) =>
				s.type === 'PseudoClassSelector' &&
				(FOCUS.has(s.name ?? '') ||
					((s.name === 'has' || s.name === 'is' || s.name === 'where' || s.name === 'global') &&
						(s.args?.children ?? []).some(namesFocus)))
		)
	);
}

/** Whether a compound selector styles its element for focus, in the
 *  wider sense: it has focus (`:focus`, `:focus-visible`), holds it
 *  (`:focus-within`), or has a focused element inside it (`:has()`
 *  naming focus anywhere in its argument). */
function focusedCompoundWide(selectors: Simple[]): boolean {
	return selectors.some(
		(s) =>
			s.type === 'PseudoClassSelector' &&
			(FOCUS.has(s.name ?? '') ||
				(s.name === 'has' && (s.args?.children ?? []).some(namesFocus)) ||
				((s.name === 'is' || s.name === 'where' || s.name === 'global') &&
					(s.args?.children ?? []).some(styledFocusedWide)))
	);
}

function styledFocusedWide(complex: Complex): boolean {
	const last = complex.children.at(-1);
	return last ? focusedCompoundWide(last.selectors) : false;
}

/** Whether any selector in a rule's list styles an element for focus,
 *  in the wider sense. */
function stylesFocusedWide(selector: string): boolean {
	const sheet = parseCss(`${selector} {}`) as unknown as {
		children: { prelude: { children: Complex[] } }[];
	};
	return sheet.children.some((rule) => rule.prelude.children.some(styledFocusedWide));
}

/** The rules in `css` that draw a focus outline and leave the app's
 *  ring in place, as `where: selector`. */
function offenders(path: string, text: string, css: string, offset: number): string[] {
	const found: string[] = [];
	postcss.parse(css).walkRules((rule) => {
		const lowered = rule.selector.toLowerCase();
		if (!lowered.includes(':focus-visible') || !stylesFocused(lowered)) return;
		// A conditional block nested in the rule styles the same element:
		// an outline drawn there needs the shadow set there, or in a block
		// around it.
		let stray = false;
		const read = (block: postcss.Container, shadowAround: boolean): void => {
			let outline = false;
			let shadow = shadowAround;
			block.each((node) => {
				if (node.type !== 'decl') return;
				const prop = node.prop.toLowerCase();
				if (
					(prop === 'outline' || prop === 'outline-style') &&
					!OFF.has(node.value.trim().toLowerCase())
				)
					outline = true;
				if (prop === 'box-shadow' && !node.value.includes('--ring')) shadow = true;
			});
			if (outline && !shadow) stray = true;
			block.each((node) => {
				if (node.type === 'atrule') read(node, shadow);
			});
		};
		read(rule, false);
		if (stray) {
			const at = offset + (rule.source?.start?.offset ?? 0);
			const line = text.slice(0, at).split('\n').length;
			found.push(`${relative(SRC, path)}:${line}: ${rule.selector.replace(/\s+/g, ' ')}`);
		}
	});
	return found;
}

function componentStyle(text: string, path: string): { css: string; offset: number } | null {
	const ast = parse(text, { modern: true, filename: path });
	return ast.css ? { css: ast.css.content.styles, offset: ast.css.content.start } : null;
}

describe('focus rings: one per control', () => {
	it('found the components and the stylesheets', () => {
		// An empty walk must not read as a clean one.
		expect(components.length).toBeGreaterThan(20);
		expect(stylesheets.length).toBeGreaterThan(0);
	});

	it('every rule that draws a focus outline turns the app ring off', () => {
		const found = [
			...stylesheets.flatMap((path) => {
				const text = readFileSync(path, 'utf8');
				return offenders(path, text, text, 0);
			}),
			...components.flatMap((path) => {
				const text = readFileSync(path, 'utf8');
				const style = componentStyle(text, path);
				return style ? offenders(path, text, style.css, style.offset) : [];
			})
		];
		expect(found, `a focus outline over the app's ring:\n${found.join('\n')}`).toEqual([]);
	});

	// The sweep passes on a clean tree, which is also what a check that
	// never fires looks like. These run it over fixtures.
	const sheetOf = (css: string) => offenders(join(SRC, '__fixture.css'), css, css, 0);

	it.each([
		['an outline', '.x:focus-visible { outline: 2px solid red; }'],
		['an outline style', '.x:focus-visible { outline-style: solid; }'],
		['one of a list', '.x:hover, .y:focus-visible { outline: 2px solid red; }'],
		[
			'inside a media query',
			'@media (min-width: 1px) { .x:focus-visible { outline: 1px dotted; } }'
		],
		['focus inside :is()', '.x:is(:hover, :focus-visible) { outline: 2px solid red; }'],
		['a nested rule', '.x { &:focus-visible { outline: 2px solid red; } }'],
		['a global selector', ':global(.x:focus-visible) { outline: 2px solid red; }'],
		[
			"the app's ring set again",
			'.x:focus-visible { outline: 2px solid red; box-shadow: var(--ring); }'
		],
		['a custom outline', '.x:focus-visible { outline: var(--focus-line); }'],
		['an escaped line style', '.x:focus-visible { outline: 2px so\\6cid red; }'],
		['an outline with no line style', '.x:focus-visible { outline: 2px red; }'],
		['a transparent outline', '.x:focus-visible { outline: 2px solid transparent; }'],
		['an inherited outline', '.x:focus-visible { outline: inherit; }'],
		[
			'a media query inside the rule',
			'.x:focus-visible { @media (min-width: 1px) { outline: 2px solid red; } }'
		],
		['a property in capitals', '.x:focus-visible { OUTLINE: 2px solid red; }'],
		['a pseudo-class in capitals', '.x:FOCUS-VISIBLE { outline: 2px solid red; }'],
		[
			'a shadow set only inside a media query',
			'.x:focus-visible { outline: 2px solid red; @media (min-width: 1px) { box-shadow: none; } }'
		]
	])('fails on %s with the ring left in place', (_name, css) => {
		expect(sheetOf(css)).toHaveLength(1);
	});

	it.each([
		['the ring turned off', '.x:focus-visible { outline: 2px solid red; box-shadow: none; }'],
		[
			'a shadow of its own',
			'.x:focus-visible { outline: 2px solid red; box-shadow: 0 0 4px red; }'
		],
		['no outline', '.x:focus-visible { outline: none; }'],
		['a zero outline', '.x:focus-visible { outline: 0; }'],
		['no outline, in capitals', '.x:focus-visible { OUTLINE: NONE; }'],
		['no focus at all', '.x:hover { outline: 2px solid red; }'],
		['focus on another element', '.x:not(:focus-visible) { outline: 2px solid red; }'],
		['a focused ancestor', '.x:focus-visible .icon { outline: 2px solid red; }'],
		['a focused child', '.x:has(:focus-visible) { outline: 2px solid red; }'],
		[
			'a media query inside the rule, the ring turned off there',
			'.x:focus-visible { @media (min-width: 1px) { outline: 2px solid red; box-shadow: none; } }'
		],
		[
			'a media query inside the rule, the ring turned off around it',
			'.x:focus-visible { box-shadow: none; @media (min-width: 1px) { outline: 2px solid red; } }'
		]
	])('passes on %s', (_name, css) => {
		expect(sheetOf(css)).toEqual([]);
	});

	it("names a component's rule by the line it is on", () => {
		const text = [
			'<button class="x">x</button>',
			'',
			'<style>',
			'\t.x {',
			'\t\tcolor: red;',
			'\t}',
			'\t.x:focus-visible {',
			'\t\toutline: 2px solid red;',
			'\t}',
			'</style>',
			''
		].join('\n');
		const path = join(SRC, 'routes', '__fixture.svelte');
		const style = componentStyle(text, path);
		expect(style).not.toBeNull();
		expect(offenders(path, text, style!.css, style!.offset)).toEqual([
			'routes/__fixture.svelte:7: .x:focus-visible'
		]);
	});
});

/** The show's colour as a style names it: `--accent` and nothing
 *  longer. `--accent-ink` and the rest of the palette are fixed. */
const SHOW_ACCENT = /--accent(?![\w-])/;

/** The app's ring, as box shadows: around a control, and inside one. */
const RING_TOKENS = new Set(['--ring', '--ring-inset']);

const lineOf = (text: string, at: number) => text.slice(0, at).split('\n').length;

/** The declarations in `css` that draw a focused element's ring in the
 *  show's colour, as `where: selector { property }`. */
function accentRings(path: string, text: string, css: string, offset: number): string[] {
	const found: string[] = [];
	postcss.parse(css).walkRules((rule) => {
		const lowered = rule.selector.toLowerCase();
		if (!lowered.includes(':focus') || !stylesFocusedWide(lowered)) return;
		const read = (parent: postcss.Container): void => {
			parent.each((node) => {
				// A conditional block inside the rule styles the same element.
				if (node.type === 'atrule') {
					read(node);
					return;
				}
				if (node.type !== 'decl' || !SHOW_ACCENT.test(node.value)) return;
				const prop = node.prop.toLowerCase();
				const edge = prop.startsWith('outline') || prop.startsWith('border');
				const ring = prop === 'box-shadow' && !node.value.includes('--ring');
				if (!edge && !ring) return;
				const line = lineOf(text, offset + (node.source?.start?.offset ?? 0));
				const selector = rule.selector.replace(/\s+/g, ' ');
				found.push(`${relative(SRC, path)}:${line}: ${selector} { ${node.prop} }`);
			});
		};
		read(rule);
	});
	return found;
}

/** Every declaration of the app's ring in `css`, as
 *  `file: selector { property: value }`. */
function ringDeclarations(path: string, css: string): string[] {
	const found: string[] = [];
	postcss.parse(css).walkDecls((decl) => {
		if (!RING_TOKENS.has(decl.prop)) return;
		const parent = decl.parent?.type === 'rule' ? (decl.parent as postcss.Rule).selector : '';
		const value = decl.value.replace(/\s+/g, ' ');
		found.push(`${relative(SRC, path)}: ${parent} { ${decl.prop}: ${value} }`);
	});
	return found;
}

/** A ring's name that is not being read: not straight after `var(`. */
const RING_NAMED = /(?<!var\(\s*)--ring(-inset)?(?![\w-])/;

/** The lines of `text` outside its style block that write a ring's name
 *  other than to read it, as `where: line`. `text` is a module, or a
 *  component, whose style block is blanked first (its declarations are
 *  `ringDeclarations`' to judge). */
function ringSetters(path: string, text: string): string[] {
	let outside = text;
	if (path.endsWith('.svelte')) {
		const ast = parse(text, { modern: true, filename: path });
		if (ast.css) {
			const { start, end } = ast.css.content;
			outside =
				text.slice(0, start) + text.slice(start, end).replace(/[^\n]/g, ' ') + text.slice(end);
		}
	}
	return outside
		.split('\n')
		.map((line, i) => ({ line: line.trim(), at: i + 1 }))
		.filter(({ line }) => RING_NAMED.test(line))
		.map(({ line, at }) => `${relative(SRC, path)}:${at}: ${line}`);
}

describe("focus rings: the app's colour, never a show's", () => {
	const styles = [
		...stylesheets.map((path) => {
			const text = readFileSync(path, 'utf8');
			return { path, text, css: text, offset: 0 };
		}),
		...components.flatMap((path) => {
			const text = readFileSync(path, 'utf8');
			const style = componentStyle(text, path);
			return style ? [{ path, text, ...style }] : [];
		})
	];

	it("declares the app's ring once, on the root, in a fixed colour", () => {
		const declared = styles.flatMap(({ path, css }) => ringDeclarations(path, css));
		// Named by file and selector: one each, in the tokens, on `:root`.
		expect(declared.map((d) => d.slice(0, d.indexOf(':', d.indexOf('{'))))).toEqual([
			'lib/design/tokens.css: :root { --ring',
			'lib/design/tokens.css: :root { --ring-inset'
		]);
		const following = declared.filter((d) => SHOW_ACCENT.test(d));
		expect(following, `a ring that follows --accent:\n${following.join('\n')}`).toEqual([]);
	});

	it("writes the app's ring's name outside a style block only to read it", () => {
		const scripts = files.filter(
			(path) => /\.(svelte|ts)$/.test(path) && !/\.(test|spec)\.ts$/.test(path)
		);
		expect(scripts.length).toBeGreaterThan(20);
		const found = scripts.flatMap((path) => ringSetters(path, readFileSync(path, 'utf8')));
		expect(found, `the app's ring named outside a style block:\n${found.join('\n')}`).toEqual([]);
	});

	it("draws no focused control's ring in the show's colour", () => {
		const found = styles.flatMap(({ path, text, css, offset }) =>
			accentRings(path, text, css, offset)
		);
		expect(found, `a focus ring in the show's colour:\n${found.join('\n')}`).toEqual([]);
	});

	// As above: the sweep is run over fixtures, so a clean tree is not
	// mistaken for a check that never fires.
	const sheetOf = (css: string) => accentRings(join(SRC, '__fixture.css'), css, css, 0);

	it.each([
		['an outline', '.x:focus-visible { outline: 2px solid var(--accent); box-shadow: none; }'],
		['an outline colour', '.x:focus-visible { outline-color: var(--accent); }'],
		[
			'a mixed outline',
			'.x:focus-visible { outline: 2px solid color-mix(in oklab, var(--accent) 70%, white); }'
		],
		['a border', '.x:hover, .x:focus-visible { border-color: var(--accent); }'],
		['a logical border', '.x:focus-visible { border-inline-start: 2px solid var(--accent); }'],
		['a ring shadow', '.x:focus-visible { box-shadow: 0 0 0 2px var(--accent); }'],
		['a fallback', '.x:focus-visible { outline: 2px solid var(--accent, red); }'],
		['focus inside :is()', '.x:is(:hover, :focus-visible) { outline: 2px solid var(--accent); }'],
		['a nested rule', '.x { &:focus-visible { outline: 2px solid var(--accent); } }'],
		['a field with focus inside', '.x:focus-within { border-color: var(--accent); }'],
		['a plain focus', '.x:focus { border-color: var(--accent); }'],
		[
			'a pill around a focused field',
			'.x:has(.field:focus-visible) { box-shadow: 0 0 8px var(--accent); }'
		],
		[
			'a pill around a field with focus inside something',
			'.x:has(.wrap > input:focus) { border-color: var(--accent); }'
		],
		['focus held, inside :is()', '.x:is(:focus-within) { border-color: var(--accent); }'],
		[
			'inside a media query',
			'@media (min-width: 1px) { .x:focus-visible { border-color: var(--accent); } }'
		],
		[
			'a media query inside the rule',
			'.x:focus-visible { @media (min-width: 1px) { border-color: var(--accent); } }'
		],
		['a property in capitals', '.x:focus-visible { OUTLINE-COLOR: var(--accent); }'],
		['a pseudo-class in capitals', '.x:Focus-Visible { border-color: var(--accent); }'],
		[
			'a container query inside a supports block inside the rule',
			'.x:focus-visible { @supports (color: red) { @container (width > 1px) { outline: 1px solid var(--accent); } } }'
		]
	])("fails on %s in the show's colour", (_name, css) => {
		expect(sheetOf(css)).toHaveLength(1);
	});

	it.each([
		[
			'a palette colour',
			'.x:focus-visible { outline: 2px solid var(--accent-ink); box-shadow: none; }'
		],
		[
			"a glow under the app's ring",
			'.x:focus-visible:hover { box-shadow: var(--ring), 0 8px 20px var(--accent); }'
		],
		['the accent on a hover alone', '.x:hover { border-color: var(--accent); }'],
		['the accent in the text', '.x:focus-visible { color: var(--accent); }'],
		['the accent in the fill', '.x:focus-visible { background: var(--accent); }'],
		['a focused ancestor', '.x:focus-visible .thumb { box-shadow: 0 0 12px var(--accent); }'],
		['a label beside a field with focus', '.x:focus-within .key { border-color: var(--accent); }'],
		['an element that is not focused', '.x:not(:focus) { border-color: var(--accent); }'],
		[
			'a pill around a field that is not focused',
			'.x:has(.field:not(:focus)) { border-color: var(--accent); }'
		]
	])('passes on %s', (_name, css) => {
		expect(sheetOf(css)).toEqual([]);
	});

	it('finds a ring declared outside the tokens, and one set from markup or script', () => {
		const path = join(SRC, 'routes', '__fixture.svelte');
		expect(ringDeclarations(path, '.page { --ring: 0 0 0 2px var(--accent); }')).toEqual([
			'routes/__fixture.svelte: .page { --ring: 0 0 0 2px var(--accent) }'
		]);
		expect(
			ringDeclarations(path, '.x { --ring-forced: none; --ring-forced-offset: -4px; }')
		).toEqual([]);
		// A component: its script, its markup and a comment are read, its
		// style block is not.
		expect(
			ringSetters(
				path,
				[
					'<script>',
					"	el.style.setProperty('--ring', ring);",
					'	el.style.setProperty("--ring-inset", ring);',
					'	el.style.setProperty(`--ring`, ring);',
					'	el.style.cssText = `--ring-inset: ${ring}`;',
					"	el.style.boxShadow = 'var( --ring-inset )';",
					'</script>',
					'',
					"<!-- the ring (`--ring`) is the app's -->",
					'<main style:--ring={ring}></main>',
					'<main style:--ring-inset={ring}></main>',
					'<main style="--ring: 0 0 0 2px {accent};"></main>',
					'<main style:--ring-forced-offset="0"></main>',
					'<main style="box-shadow: var(--ring);"></main>',
					'',
					'<style>',
					'	.page {',
					'		--ring: 0 0 0 2px red;',
					'	}',
					'</style>'
				].join('\n')
			).map((l) => l.slice(0, l.indexOf(': ')))
		).toEqual([
			'routes/__fixture.svelte:2',
			'routes/__fixture.svelte:3',
			'routes/__fixture.svelte:4',
			'routes/__fixture.svelte:5',
			'routes/__fixture.svelte:9',
			'routes/__fixture.svelte:10',
			'routes/__fixture.svelte:11',
			'routes/__fixture.svelte:12'
		]);
		// A module is read whole.
		expect(
			ringSetters(
				join(SRC, 'lib', '__fixture.ts'),
				["el.style.setProperty('--ring', ring);", "const shadow = 'var(--ring)';"].join('\n')
			).map((l) => l.slice(0, l.indexOf(': ')))
		).toEqual(['lib/__fixture.ts:1']);
	});
});

/** The app's ring being read into a `box-shadow`. */
const RING_READ = /var\(\s*--ring(-inset)?\s*[,)]/;
/** The launch splash's stylesheet: a page of its own, outside `src/`. */
const SPLASH = join(FRONTEND, '..', 'electron', 'splash', 'splash.css');

/** A media query for a forced-colours theme, matched as text. */
const FORCED = /\(\s*forced-colors\s*:\s*active\s*\)/;

const forcedBlock = (node: postcss.Node | undefined): boolean =>
	node?.type === 'atrule' &&
	(node as postcss.AtRule).name.toLowerCase() === 'media' &&
	FORCED.test((node as postcss.AtRule).params.toLowerCase());

/** The declarations in `css` that give a focused element a ring that is
 *  not the app's, as `where: selector { property }`: an outline outside
 *  a forced-colours block, an outline inside one that does not name
 *  `CanvasText`, or a `box-shadow` that is neither `none` nor reads the
 *  app's ring. */
function ownRings(path: string, text: string, css: string, offset: number): string[] {
	const found: string[] = [];
	postcss.parse(css).walkRules((rule) => {
		const lowered = rule.selector.toLowerCase();
		if (!lowered.includes(':focus') || !stylesFocusedWide(lowered)) return;
		let around = false;
		for (let up: postcss.Node | undefined = rule.parent; up; up = up.parent) {
			if (forcedBlock(up)) around = true;
		}
		const read = (parent: postcss.Container, forced: boolean): void => {
			parent.each((node) => {
				// A conditional block inside the rule styles the same element.
				if (node.type === 'atrule') {
					read(node, forced || forcedBlock(node));
					return;
				}
				if (node.type !== 'decl') return;
				const prop = node.prop.toLowerCase();
				const value = node.value.trim();
				let stray = false;
				if (prop === 'outline' || prop === 'outline-style') {
					const off = OFF.has(value.toLowerCase());
					stray = forced ? !off && !value.includes('CanvasText') : !off;
				} else if (prop === 'box-shadow') {
					stray = value.toLowerCase() !== 'none' && !RING_READ.test(value);
				}
				if (!stray) return;
				const line = lineOf(text, offset + (node.source?.start?.offset ?? 0));
				const selector = rule.selector.replace(/\s+/g, ' ');
				found.push(`${relative(SRC, path)}:${line}: ${selector} { ${node.prop} }`);
			});
		};
		read(rule, around);
	});
	return found;
}

describe("focus rings: the app's ring and no other", () => {
	const styles = [
		...stylesheets.map((path) => {
			const text = readFileSync(path, 'utf8');
			return { path, text, css: text, offset: 0 };
		}),
		...components.flatMap((path) => {
			const text = readFileSync(path, 'utf8');
			const style = componentStyle(text, path);
			return style ? [{ path, text, ...style }] : [];
		})
	];

	it('reads the rules that style an element for focus', () => {
		// An empty walk must not read as a clean one: the tokens' own rule
		// and the rail's are among them.
		const focused = styles.flatMap(({ css }) => {
			const selectors: string[] = [];
			postcss.parse(css).walkRules((rule) => {
				const lowered = rule.selector.toLowerCase();
				if (lowered.includes(':focus') && stylesFocusedWide(lowered)) selectors.push(lowered);
			});
			return selectors;
		});
		expect(focused.length).toBeGreaterThan(20);
		expect(focused).toContain(':focus-visible');
	});

	it("gives no focused control a ring but the app's", () => {
		const found = styles.flatMap(({ path, text, css, offset }) =>
			ownRings(path, text, css, offset)
		);
		expect(found, `a focus ring that is not the app's:\n${found.join('\n')}`).toEqual([]);
	});

	it("holds the splash's page to the app's ring, copied from the tokens", () => {
		const splash = readFileSync(SPLASH, 'utf8');
		const tokens = readFileSync(join(SRC, 'lib', 'design', 'tokens.css'), 'utf8');
		expect(ownRings(SPLASH, splash, splash, 0)).toEqual([]);
		// It styles focus, and with the ring: a page with no focus rule
		// would pass the line above.
		const rings: string[] = [];
		postcss.parse(splash).walkRules((rule) => {
			if (!stylesFocusedWide(rule.selector.toLowerCase())) return;
			rule.walkDecls('box-shadow', (decl) => {
				if (RING_READ.test(decl.value)) rings.push(rule.selector);
			});
		});
		expect(rings.length).toBeGreaterThan(0);
		// The copy says what the original says.
		const declared = (css: string, prop: string) => {
			const values: string[] = [];
			postcss.parse(css).walkDecls(prop, (decl) => {
				values.push(decl.value.replace(/\s+/g, ' ').trim().toLowerCase());
			});
			return values;
		};
		for (const prop of ['--ring', '--ink-000', '--accent-ink']) {
			expect(declared(tokens, prop), `${prop} in the tokens`).toHaveLength(1);
			expect(declared(splash, prop), `${prop} in the splash's page`).toEqual(
				declared(tokens, prop)
			);
		}
	});

	// As above: the sweep is run over fixtures, so a clean tree is not
	// mistaken for a check that never fires.
	const sheetOf = (css: string) => ownRings(join(SRC, '__fixture.css'), css, css, 0);

	it.each([
		['an outline in a palette colour', '.x:focus-visible { outline: 2px solid var(--brand); }'],
		[
			'an outline with the app ring turned off',
			'.x:focus-visible { outline: 2px solid var(--bone-100); outline-offset: 2px; box-shadow: none; }'
		],
		['an outline style', '.x:focus-visible { outline-style: solid; }'],
		['a ring written out', '.x:focus-visible { box-shadow: 0 0 0 2px #000, 0 0 0 4px #5d83a5; }'],
		[
			'a ring in another colour',
			'.x:focus-visible { outline: none; box-shadow: 0 0 0 2px var(--ink-000), 0 0 0 4px var(--brand); }'
		],
		['a glow alone', '.x:focus-visible { box-shadow: 0 0 8px var(--brand); }'],
		['a pill holding focus', '.x:focus-within { box-shadow: 0 0 0 3px var(--bone-200); }'],
		['a plain focus', '.x:focus { outline: 1px dotted; }'],
		[
			'a pill around a focused field',
			'.x:has(.field:focus-visible) { box-shadow: 0 0 0 2px var(--brand); }'
		],
		['one of a list', '.x:hover, .y:focus-visible { box-shadow: 0 0 0 2px red; }'],
		['focus inside :is()', '.x:is(:hover, :focus-visible) { outline: 2px solid red; }'],
		['a nested rule', '.x { &:focus-visible { outline: 2px solid red; } }'],
		['a global selector', ':global(.x:focus-visible) { outline: 2px solid red; }'],
		[
			'inside a media query that is not a forced-colours one',
			'@media (min-width: 1px) { .x:focus-visible { outline: 2px solid CanvasText; } }'
		],
		[
			'a media query inside the rule',
			'.x:focus-visible { @media (min-width: 1px) { box-shadow: 0 0 0 2px red; } }'
		],
		[
			'a forced-colours outline in a colour of its own',
			'@media (forced-colors: active) { .x:focus-visible { outline: 2px solid var(--brand); } }'
		],
		[
			'a forced-colours block that brings a shadow back',
			'@media (forced-colors: active) { .x:focus-visible { box-shadow: 0 0 0 2px Highlight; } }'
		],
		['a property in capitals', '.x:focus-visible { OUTLINE: 2px solid red; }'],
		['a pseudo-class in capitals', '.x:FOCUS-WITHIN { box-shadow: 0 0 0 2px red; }'],
		[
			"a property that only starts like the ring's",
			'.x:focus-visible { box-shadow: var(--ring-mine); }'
		],
		[
			'the forced-colours ring read as a shadow',
			'.x:focus-visible { box-shadow: var(--ring-forced); }'
		]
	])('fails on %s', (_name, css, count = 1) => {
		expect(sheetOf(css)).toHaveLength(count);
	});

	it.each([
		["the app's ring", '.x:focus-visible { box-shadow: var(--ring); }'],
		[
			"the app's ring, drawn inside",
			'.x:focus-visible { outline: none; box-shadow: var(--ring-inset); }'
		],
		[
			"a glow beside the app's ring",
			'.x:focus-visible:hover { box-shadow: var(--ring), 0 8px 20px var(--brand); }'
		],
		["the app's ring with a fallback", '.x:focus-visible { box-shadow: var( --ring , none); }'],
		['the ring turned off', '.x:focus-visible { outline: 0; box-shadow: none; }'],
		['the ring turned off, in capitals', '.x:focus { OUTLINE: NONE; BOX-SHADOW: NONE; }'],
		[
			"a pill around a focused field, in the app's ring",
			'.x:has(input:focus-visible) { box-shadow: var(--ring); }'
		],
		['a border in a neutral', '.x:focus { outline: none; border-color: var(--bone-300); }'],
		['no focus at all', '.x:hover { outline: 2px solid red; box-shadow: 0 0 0 2px red; }'],
		['an element that is not focused', '.x:not(:focus-visible) { outline: 2px solid red; }'],
		['a focused ancestor', '.x:focus-visible .poster { box-shadow: 0 0 0 2px red; }'],
		['an element beside a focused one', '.x:focus-visible + .track { box-shadow: 0 0 0 2px red; }'],
		[
			"a forced-colours theme's outline",
			'@media (forced-colors: active) { .x:focus-visible { outline: 2px solid CanvasText; box-shadow: none; } }'
		],
		[
			"a forced-colours theme's outline, through the tokens' property",
			'@media (forced-colors: active) { .x:has(input:focus-visible) { outline: var(--ring-forced, 2px solid CanvasText); } }'
		],
		[
			"a forced-colours theme's outline, in a block inside the rule",
			'.x:focus-visible { box-shadow: var(--ring); @media (forced-colors: active) { outline: 2px solid CanvasText; } }'
		],
		[
			'a forced-colours block inside another query',
			'@media (forced-colors: active) { @supports (color: red) { .x:focus-visible { outline: 2px solid CanvasText; } } }'
		]
	])('passes on %s', (_name, css) => {
		expect(sheetOf(css)).toEqual([]);
	});

	it("names a component's declaration by the line it is on", () => {
		const text = [
			'<button class="x">x</button>',
			'',
			'<style>',
			'\t.x:focus-visible {',
			'\t\toutline: none;',
			'\t\tbox-shadow: 0 0 0 2px red;',
			'\t}',
			'</style>',
			''
		].join('\n');
		const path = join(SRC, 'routes', '__fixture.svelte');
		const style = componentStyle(text, path);
		expect(style).not.toBeNull();
		expect(ownRings(path, text, style!.css, style!.offset)).toEqual([
			'routes/__fixture.svelte:6: .x:focus-visible { box-shadow }'
		]);
	});
});
