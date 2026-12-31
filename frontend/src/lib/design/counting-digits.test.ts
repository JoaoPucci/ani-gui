// Numbers that count while they are read keep their digits' width.
//
// Inter's digits are proportional by default: a 1 is narrower than a 0,
// so a number that changes in place (the player's time, a countdown, a
// download's progress) shifts what follows it, and itself, a little at
// every tick. The faces the app named were never drawn on most machines,
// so nobody saw it; now Inter ships and draws them, and each such number
// set in it asks for tabular digits. The mono face's digits are of one
// width already.
//
// Each place is named here with the rule that draws it, read from the
// component's own stylesheet through Svelte's parser and PostCSS.

import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { parse } from 'svelte/compiler';
import { describe, expect, test } from 'vitest';

const SRC = path.resolve(__dirname, '..', '..');

/** The numbers that count in the body face, by the component and the
 *  rule that sets them. */
const COUNTING = [
	{
		file: 'routes/play/[id]/+page.svelte',
		rule: '.pc-time',
		what: "the player's time, a second at a time"
	},
	{
		file: 'lib/components/Toast.svelte',
		rule: '.message',
		what: 'a toast counting down ("saving in 12 s")'
	},
	{
		file: 'lib/components/DownloadBar.svelte',
		rule: '.dl-bar-suffix',
		what: "the download bar's episode and count, as episodes land"
	},
	{
		file: 'lib/components/DownloadDock.svelte',
		rule: '.dl-row-ep',
		what: "a download row's episode, as episodes land"
	}
] as const;

/** The declarations of `selector` in the component's stylesheet. */
function declarations(file: string, selector: string): Record<string, string> {
	const source = fs.readFileSync(path.join(SRC, file), 'utf8');
	const ast = parse(source, { modern: true });
	if (!ast.css) throw new Error(`${file} has no stylesheet`);
	const css = source.slice(ast.css.content.start, ast.css.content.end);
	const out: Record<string, string> = {};
	let found = false;
	postcss.parse(css).walkRules((rule) => {
		if (!rule.selectors.includes(selector)) return;
		found = true;
		rule.walkDecls((d) => {
			out[d.prop] = d.value;
		});
	});
	if (!found) throw new Error(`${file} has no rule for ${selector}`);
	return out;
}

describe('a number that counts in the body face keeps its digits one width', () => {
	for (const place of COUNTING) {
		test(`${place.what} (${place.file} ${place.rule})`, () => {
			expect(declarations(place.file, place.rule)['font-variant-numeric'] ?? '').toMatch(
				/\btabular-nums\b/
			);
		});
	}
});
