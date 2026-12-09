// An image's `load` and `error` reach the app through an action from
// $lib/images/image-events, never through an `onload` or `onerror`
// written on the `<img>`.
//
// The browser goes on loading an image after the element is taken out
// of the page, and Svelte leaves a handler written on an `<img>` in
// place when it takes the element down (it removes one only from the
// window, the document, its body and media elements). So the handler
// runs after its frame is gone, and reads what it names then: a
// `$derived` of a destroyed component, which Svelte answers with its
// last value and a `derived_inert` warning, or the page's state as it
// is by then, which belongs to whatever the page shows next. A poster
// card recorded a failure in the next page's visit that way, and the
// Home hero measured the show it had left for the one it had moved on
// to. The actions bind what the event is about when the image is
// drawn, and stop listening when it is taken down.
//
// Held by an ESLint rule (eslint.config.js), whose Svelte parser sees
// the markup: in a component under src/, an `<img>` carries no
// `onload` or `onerror` attribute (or its capture form,
// `onloadcapture`, `onerrorcapture`), written out or shorthand, and no
// `on:load` or `on:error` directive. This runs the project's own
// config over small fixtures to prove the rule is configured and
// fires, and that the action form passes.
//
// What it does not see: a handler spread onto an `<img>` from an
// object (`{...attrs}`), an `<img>` made with `<svelte:element>` or in
// script, a capture handler for `load` or `error` on an element that
// holds an image (which hears the image's event too), and components
// under src/lib/motion/, which take their restricted syntax from a
// block of their own. None of these is in the app today.

import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ESLint } from 'eslint';
import { describe, expect, it } from 'vitest';

import { ruleMessages } from './rule-messages';

const FRONTEND = fileURLToPath(new URL('../..', import.meta.url));

// The rule reads markup alone, which parses the same without a
// TypeScript program: no project service, as in typed-answers.test.ts.
const eslint = new ESLint({
	cwd: FRONTEND,
	overrideConfig: {
		files: ['**/*.svelte'],
		languageOptions: { parserOptions: { projectService: false } }
	}
});

const FILE = 'src/routes/__image-events-fixture.svelte';

async function lint(markup: string): Promise<string[]> {
	const code = `<script lang="ts">\n\tlet { url, note }: { url: string; note: (u: string) => void } = $props();\n\tconst report = (_img: HTMLImageElement, _u: string) => {};\n</script>\n\n${markup}\n`;
	const [result] = await eslint.lintText(code, { filePath: join(FRONTEND, FILE) });
	return ruleMessages(result, FILE, ['no-restricted-syntax']);
}

describe('image events', () => {
	it.each([
		['an onerror handler', `<img src={url} alt="" onerror={() => note(url)} />`],
		['an onload handler', `<img src={url} alt="" onload={() => note(url)} />`],
		['a shorthand onerror', `<img src={url} alt="" {onerror} />`],
		['a shorthand onerrorcapture', `<img src={url} alt="" {onerrorcapture} />`],
		['a shorthand onloadcapture', `<img src={url} alt="" {onloadcapture} />`],
		['an onerrorcapture handler', `<img src={url} alt="" onerrorcapture={() => note(url)} />`],
		['an onloadcapture handler', `<img src={url} alt="" onloadcapture={() => note(url)} />`],
		['an on:error directive', `<img src={url} alt="" on:error={() => note(url)} />`],
		['an on:load directive', `<img src={url} alt="" on:load={() => note(url)} />`]
	])(
		'ESLint refuses %s on an <img>',
		async (_what, markup) => {
			const messages = await lint(markup);
			expect(messages).toHaveLength(1);
			expect(messages[0]).toMatch(/\$lib\/images\/image-events/);
		},
		30_000
	);

	it('allows an action from $lib/images/image-events, and other elements’ handlers', async () => {
		expect(
			await lint(
				`<img src={url} alt="" use:report={url} />\n<button type="button" onclick={() => note(url)}>{url}</button>`
			)
		).toEqual([]);
	}, 30_000);
});
