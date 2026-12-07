// No text is set smaller than the smallest size the tokens name.
//
// `src/lib/design/tokens.css` names the type scale, and its smallest
// step is `--type-micro`, 0.75rem: 12px. Text under that is hard to
// read at a desk and worse on a television across a room, and the
// labels that slipped under it did so one at a time: an episode tile's
// "Not listed yet" came out at 8px beside a 12px line.
//
// Held as constraints on the stylesheets and on each component's style
// block, read by postcss and Svelte's own parser. A value is judged
// only where it is one number and a unit, and then by what the number
// comes to:
//
// - A `font-size` written as one length in `px` or `rem` is at least
//   the floor. A rem is taken as 16px, the browser's own default: the
//   root's size is the scale's body step, 1rem (`tokens.css`).
// - Every `px` or `rem` length in a `font` shorthand is at least the
//   floor, its line height as well as its size, whether or not spaces
//   stand around the slash between them: a line shorter than the
//   smallest text is no line for text. The shorthand is not taken
//   apart beyond its spaces and slashes.
// - A `font-size`, or a length in a `font` shorthand, written in any
//   other absolute unit (`pt`, `pc`, `in`, `cm`, `mm`, `q`) is refused
//   whatever it comes to: the scale is in rem.
// - A custom property whose name starts `--type-` is held to the first
//   and third rules where it is declared, so the scale itself cannot
//   gain a step under its floor.
// - The floor the sweep uses is read from `--type-micro` as
//   `tokens.css` declares it, which must be a `rem` length. (The
//   fixtures below are run against a floor of 12 of their own.)
//
// The launch splash is a page of its own, outside `src/`
// (`electron/splash/splash.css`), and is read with the rest: its text
// is the first a viewer sees. No other stylesheet outside `src/` is
// read.
//
// Property names and units are compared in lower case, however they
// are written.
//
// What it does not see, deliberately. Each of these is a size that
// depends on something this does not read, and the Electron e2e
// (`electron/e2e/type-floor.spec.ts`) measures the size text really has
// on the pages it walks:
//
// - A size relative to the parent's: `em`, `%`, `smaller`.
// - A keyword size (`x-small`, which is 10px whatever the parent's),
//   and a system font named in the shorthand (`font: small-caption`),
//   sized by the platform.
// - A size relative to the root's by a unit other than `rem` (`rex`,
//   `rlh`), and a root given a size other than the body step: a rem
//   would then not be 16px.
// - A number written with an exponent (`1e1px`).
// - A size computed or chosen: `calc()`, `min()`, `max()`, `clamp()`,
//   whatever lengths they hold. The tile's label was one of these
//   (`calc(1em * 2 / 3)`).
// - A size reached through a custom property not named `--type-…`.
// - A size relative to the window (`vw`, `vh`, `cqi` and the like).
// - Text drawn smaller by a transform (`scale`) or `zoom`, and text in
//   an image or drawn on a canvas.
// - A size set from markup (a `style` attribute or directive) or from
//   script.

import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

import fc from 'fast-check';
import postcss from 'postcss';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const FRONTEND = fileURLToPath(new URL('../..', import.meta.url));
const SRC = join(FRONTEND, 'src');
const GENERATED = join(SRC, 'lib', 'paraglide');
const TOKENS = join(SRC, 'lib', 'design', 'tokens.css');
/** The launch splash's stylesheet: a page of its own, outside `src/`. */
const SPLASH = join(FRONTEND, '..', 'electron', 'splash', 'splash.css');

const files = (readdirSync(SRC, { recursive: true }) as string[])
	.map((rel) => join(SRC, rel))
	.filter((path) => !path.startsWith(GENERATED));
const components = files.filter((path) => path.endsWith('.svelte'));
const stylesheets = files.filter((path) => path.endsWith('.css'));

function componentStyle(text: string, path: string): string | null {
	const ast = parse(text, { modern: true, filename: path });
	return ast.css ? ast.css.content.styles : null;
}

/** One length and nothing else: a number and a unit. */
const LENGTH = /^([+-]?(?:\d+\.?\d*|\.\d+))([a-z]+)$/;
const ROOT_PX = 16;
const OTHER_ABSOLUTE = new Set(['pt', 'pc', 'in', 'cm', 'mm', 'q']);

/** The floor in px, from `--type-micro` in `css`. */
function floorOf(css: string): number {
	const declared: string[] = [];
	postcss.parse(css).walkDecls('--type-micro', (decl) => {
		declared.push(decl.value.trim().toLowerCase());
	});
	if (declared.length !== 1) throw new Error(`--type-micro is declared ${declared.length} times`);
	const length = LENGTH.exec(declared[0]);
	if (!length || length[2] !== 'rem') {
		throw new Error(`--type-micro is not a rem length: ${declared[0]}`);
	}
	return Number(length[1]) * ROOT_PX;
}

/** What is wrong with a size written as `token`, if it is one length:
 *  under the floor, or in an absolute unit the scale does not use.
 *  Null for a size this does not judge. */
function under(token: string, floor: number): string | null {
	const length = LENGTH.exec(token);
	if (!length) return null;
	const [, number, unit] = length;
	if (OTHER_ABSOLUTE.has(unit)) return `a size in ${unit}`;
	if (unit !== 'px' && unit !== 'rem') return null;
	const px = Number(number) * (unit === 'rem' ? ROOT_PX : 1);
	return px < floor ? `${px}px, under the ${floor}px floor` : null;
}

/** The lengths a `font` shorthand writes in px, rem or another
 *  absolute unit: each of its parts, between spaces and slashes, that
 *  is one. Its size and its line height, where they are lengths. */
function shorthandLengths(value: string): string[] {
	return value.split(/[\s/]+/).filter((part) => {
		const length = LENGTH.exec(part);
		return (
			length !== null &&
			(length[2] === 'px' || length[2] === 'rem' || OTHER_ABSOLUTE.has(length[2]))
		);
	});
}

/** The declarations in `css` that set text under the floor, as
 *  `file: selector { property: value } (why)`. */
function small(path: string, css: string, floor: number): string[] {
	const found: string[] = [];
	postcss.parse(css).walkDecls((decl) => {
		const prop = decl.prop.toLowerCase();
		const value = decl.value.trim().toLowerCase();
		let sizes: string[] = [];
		if (prop === 'font-size' || prop.startsWith('--type-')) sizes = [value];
		else if (prop === 'font') sizes = shorthandLengths(value);
		const why = sizes.map((size) => under(size, floor)).find((w) => w !== null);
		if (!why) return;
		const parent = decl.parent?.type === 'rule' ? (decl.parent as postcss.Rule).selector : '';
		const selector = parent.replace(/\s+/g, ' ');
		found.push(`${relative(SRC, path)}: ${selector} { ${decl.prop}: ${decl.value} } (${why})`);
	});
	return found;
}

describe('no text is set under the smallest size the tokens name', () => {
	const floor = floorOf(readFileSync(TOKENS, 'utf8'));
	const styles = [
		...[...stylesheets, SPLASH].map((path) => ({ path, css: readFileSync(path, 'utf8') })),
		...components.flatMap((path) => {
			const css = componentStyle(readFileSync(path, 'utf8'), path);
			return css === null ? [] : [{ path, css }];
		})
	];

	it('found the components, the stylesheets and the floor', () => {
		// An empty walk must not read as a clean one.
		expect(components.length).toBeGreaterThan(20);
		expect(stylesheets.length).toBeGreaterThan(0);
		expect(floor).toBeGreaterThan(0);
	});

	it('sets no size under the floor', () => {
		const found = styles.flatMap(({ path, css }) => small(path, css, floor));
		expect(found, `text set under the floor:\n${found.join('\n')}`).toEqual([]);
	});

	// As in the focus ring's lint: the sweep is run over fixtures, so a
	// clean tree is not the only thing it has ever seen.
	const sheetOf = (css: string) => small(join(SRC, '__fixture.css'), css, 12);

	it.each([
		['a size in px', '.x { font-size: 11px; }'],
		['a size in rem', '.x { font-size: 0.6875rem; }'],
		['a size with no leading zero', '.x { font-size: .7rem; }'],
		['a size in a shorthand', '.x { font: 600 0.65rem/1.3 var(--font-mono); }'],
		['a shorthand with no line height', '.x { font: italic 10px serif; }'],
		['a size in points', '.x { font-size: 12pt; }'],
		['a shorthand in points', '.x { font: 9pt/1 serif; }'],
		['a line height under the floor', '.x { font: 1rem/0.5rem serif; }'],
		['a line height under the floor, spaced', '.x { font: 600 var(--type-meta) / 11px serif; }'],
		['a step of the scale', ':root { --type-nano: 0.5rem; }'],
		['a size inside a media query', '@media (min-width: 1px) { .x { font-size: 8px; } }'],
		['a property in capitals', '.x { FONT-SIZE: 8PX; }'],
		['a size marked important', '.x { font-size: 10px !important; }']
	])('fails on %s', (_name, css) => {
		expect(sheetOf(css)).toHaveLength(1);
	});

	it.each([
		['the floor itself', '.x { font-size: 0.75rem; }'],
		['the floor in px', '.x { font-size: 12px; }'],
		['a token', '.x { font-size: var(--type-micro); }'],
		['a shorthand at the floor', '.x { font: 600 0.75rem/1.3 var(--font-mono); }'],
		['a shorthand that names no size', '.x { font: inherit; }'],
		['a line height with no unit', '.x { font: 600 var(--type-meta) / 1.1 serif; }'],
		['a line height at the floor', '.x { font: 1rem / 0.75rem serif; }'],
		['the scale as it stands', ':root { --type-micro: 0.75rem; --type-meta: 0.875rem; }'],
		// Not seen, as the header says: relative, computed or indirect.
		['a size in em', '.x { font-size: 0.5em; }'],
		['a percentage', '.x { font-size: 50%; }'],
		['a keyword', '.x { font-size: smaller; }'],
		['a calculation', '.x { font-size: calc(1em * 2 / 3); }'],
		['a clamp', '.x { font-size: clamp(8px, 1vw, 10px); }'],
		['another custom property', '.x { --size: 8px; font-size: var(--size); }'],
		['another property in px', '.x { margin: 4px; letter-spacing: 0.5px; }']
	])('passes %s', (_name, css) => {
		expect(sheetOf(css)).toEqual([]);
	});

	it('judges a px or rem length by what it comes to, whatever the floor', () => {
		fc.assert(
			fc.property(
				// Hundredths, so the number is written the way a stylesheet
				// writes one (no exponent).
				fc.integer({ min: 0, max: 4000 }),
				fc.constantFrom('px', 'rem'),
				fc.integer({ min: 1, max: 40 }),
				(hundredths, unit, floor) => {
					const number = (hundredths / 100).toString();
					const px = Number(number) * (unit === 'rem' ? 16 : 1);
					const verdict = under(`${number}${unit}`, floor);
					expect(verdict !== null).toBe(px < floor);
					// The same size inside a shorthand is a length judged,
					// glued to its line height or spaced from it.
					expect(shorthandLengths(`600 ${number}${unit}/1.3 serif`)).toEqual([`${number}${unit}`]);
					expect(shorthandLengths(`${number}${unit} / 1rem serif`)).toEqual([
						`${number}${unit}`,
						'1rem'
					]);
				}
			)
		);
	});

	it('judges no relative length and refuses every other absolute one', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 0, max: 4000 }),
				fc.constantFrom('em', '%', 'vw', 'vh', 'ch', 'ex', 'lh', 'cqi'),
				fc.constantFrom('pt', 'pc', 'in', 'cm', 'mm', 'q'),
				(hundredths, relative, absolute) => {
					const number = (hundredths / 100).toString();
					expect(under(`${number}${relative}`, 12)).toBeNull();
					expect(under(`${number}${absolute}`, 12)).not.toBeNull();
				}
			)
		);
	});

	it('reads the floor from the token and refuses one it cannot read', () => {
		expect(floorOf(':root { --type-micro: 0.75rem; }')).toBe(12);
		expect(floorOf(':root { --type-micro: 0.875REM; }')).toBe(14);
		expect(() => floorOf(':root { --type-micro: 12px; }')).toThrow(/not a rem length/);
		expect(() => floorOf(':root { --type-meta: 1rem; }')).toThrow(/declared 0 times/);
		expect(() => floorOf(':root { --type-micro: 1rem; } .x { --type-micro: 2rem; }')).toThrow(
			/declared 2 times/
		);
	});
});
