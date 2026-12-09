// The franchise page and its placeholder stand in one frame.
//
// While its answer is being read the franchise route draws a
// placeholder of the page (`FranchiseSkeleton.svelte`): the page's own
// frame (`FranchiseView.svelte`) in fills, so the page lands where the
// placeholder stood. The placeholder once restated that frame in its
// own stylesheet. When the page's band and masthead were reframed the
// copy stayed as it was, and the page jumped when it landed.
//
// The frame is one component now (`FranchiseFrame.svelte`): the show
// page's hero band, and where the masthead, its poster and its text
// stand under it. This holds that it stays one, by parsers and by
// syntactic constraints, never by reading what a rule means: Svelte's
// compiler finds each component's markup and stylesheet, and postcss
// reads the stylesheets.
//
// - The frame draws the hero band, handed the artwork it was handed,
//   and states a rule for each part of the frame.
// - The page and the placeholder each draw the frame, and neither
//   draws a band of its own.
// - Neither states a rule that names a class the frame's stylesheet
//   names. A rule for `.masthead` in either would be a second copy of
//   the frame, or a change to it that the other does not get. Nor does
//   the masthead's words (`FranchiseMasthead.svelte`), which both draw
//   inside the frame, and which draws no band either.
//
// What it does not see:
//
// - The words inside the masthead's text, which are one component the
//   page and the placeholder both draw, and the rows under them, which
//   the placeholder restates from the page.
//   `electron/e2e/franchise-loading.spec.ts` and
//   `franchise-placeholder-wrap.spec.ts` measure both against the page
//   in the packaged app.
// - A rule that reaches the frame's elements without naming their
//   classes: from the page or the placeholder itself by element or
//   position (`.franchise :global(section)`), from a global
//   stylesheet, or from a `:global(...)` selector in another
//   component.
// - Whether the frame is right. That is the same spec's, and
//   `electron/e2e/franchise-hero.spec.ts`'s.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import postcss from 'postcss';
import { parse } from 'svelte/compiler';
import { describe, expect, it } from 'vitest';

const DIR = fileURLToPath(new URL('../../src/lib/watch-order', import.meta.url));

type SvelteAst = ReturnType<typeof parse>;
interface AstNode {
	type: string;
	[key: string]: unknown;
}

/** A component under `$lib/watch-order`, parsed, or null where there is none. */
function component(name: string): SvelteAst | null {
	const path = join(DIR, name);
	if (!existsSync(path)) return null;
	return parse(readFileSync(path, 'utf8'), { modern: true, filename: path });
}

function walk(node: unknown, visit: (node: AstNode) => void): void {
	if (Array.isArray(node)) {
		for (const child of node) walk(child, visit);
		return;
	}
	if (!node || typeof node !== 'object') return;
	const n = node as AstNode;
	if (typeof n.type === 'string') visit(n);
	for (const [key, value] of Object.entries(n)) {
		if (key === 'parent' || key === 'metadata') continue;
		if (value && typeof value === 'object') walk(value, visit);
	}
}

/** The components `ast`'s markup draws, by name. */
function drawn(ast: SvelteAst): string[] {
	const names: string[] = [];
	walk(ast.fragment, (node) => {
		if (node.type === 'Component') names.push(node.name as string);
	});
	return names;
}

/** Each rule of `ast`'s stylesheet, with the classes its selectors name. */
function rules(ast: SvelteAst): { selector: string; classes: string[] }[] {
	if (!ast.css) return [];
	const found: { selector: string; classes: string[] }[] = [];
	postcss.parse(ast.css.content.styles).walkRules((rule) => {
		// A keyframe's `from` and `50%` are not selectors.
		if (rule.parent?.type === 'atrule' && /keyframes$/.test((rule.parent as postcss.AtRule).name)) {
			return;
		}
		found.push({
			selector: rule.selector,
			classes: [...rule.selector.matchAll(/\.([\w-]+)/g)].map((m) => m[1])
		});
	});
	return found;
}

/** The parts of the frame: each has a rule in the frame's stylesheet. */
const PARTS = ['content', 'masthead', 'poster-frame', 'masthead-text'];

const frame = component('FranchiseFrame.svelte');
const frameClasses = new Set(frame ? rules(frame).flatMap((rule) => rule.classes) : []);

describe('the franchise page and its placeholder stand in one frame', () => {
	it('the frame draws the hero band, and places the masthead, its poster and its text', () => {
		expect(frame, 'FranchiseFrame.svelte is there').not.toBeNull();
		expect(drawn(frame!)).toContain('HeroBand');
		// The band is handed the frame's own `art`, as written: with
		// none it draws its placeholder, which is the placeholder's band.
		const bands: string[] = [];
		walk(frame!.fragment, (node) => {
			if (node.type !== 'Component' || node.name !== 'HeroBand') return;
			for (const attr of node.attributes as AstNode[]) {
				if (attr.type !== 'Attribute' || attr.name !== 'art') continue;
				const value = (Array.isArray(attr.value) ? attr.value[0] : attr.value) as AstNode;
				const expression = value?.expression as AstNode | undefined;
				bands.push(`${expression?.type}:${String(expression?.name)}`);
			}
		});
		expect(bands).toEqual(['Identifier:art']);
		for (const part of PARTS) expect([...frameClasses]).toContain(part);
	});

	it.each(['FranchiseView.svelte', 'FranchiseSkeleton.svelte'])(
		'%s draws the frame, and no band or frame rule of its own',
		(name) => {
			const ast = component(name);
			expect(ast, `${name} is there`).not.toBeNull();
			expect(drawn(ast!)).toContain('FranchiseFrame');
			expect(drawn(ast!)).not.toContain('HeroBand');

			// With no frame to read, the parts are still the frame's.
			const held = new Set([...PARTS, ...frameClasses]);
			const own = rules(ast!)
				.filter((rule) => rule.classes.some((c) => held.has(c)))
				.map((rule) => rule.selector);
			expect(own).toEqual([]);
		}
	);

	it('FranchiseMasthead.svelte, drawn inside the frame, states no frame rule and draws no band', () => {
		const ast = component('FranchiseMasthead.svelte');
		expect(ast, 'FranchiseMasthead.svelte is there').not.toBeNull();
		expect(drawn(ast!)).not.toContain('HeroBand');
		expect(drawn(ast!)).not.toContain('FranchiseFrame');
		const held = new Set([...PARTS, ...frameClasses]);
		const own = rules(ast!)
			.filter((rule) => rule.classes.some((c) => held.has(c)))
			.map((rule) => rule.selector);
		expect(own).toEqual([]);
	});
});
