// The page's template names no language and no direction of its own.
//
// `src/app.html` is one file for every locale: whatever `lang` or
// `dir` it carried would be the same for all of them, and right for
// one at most. The client hook sets both from the locale the session
// runs in (`$lib/settings/document-locale.ts`), before any route
// renders. An attribute left in the template would be a second owner
// that is right until the hook fails to run and wrong from then on,
// with nothing to say which of the two a reader is looking at.
//
// A syntactic constraint: the template's `<html>` tag carries no
// `lang` and no `dir` attribute. What it does not know: whether the
// hook ran (the end-to-end suite reads the attribute in the packaged
// app, in every locale), and what any other document carries (the
// splash and the sign-in pages are the shell's, with tests of their
// own).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const TEMPLATE = fileURLToPath(new URL('../../src/app.html', import.meta.url));

describe('the page template', () => {
	const tags = readFileSync(TEMPLATE, 'utf8').match(/<html\b[^>]*>/gi) ?? [];

	it('has one <html> tag', () => {
		expect(tags).toHaveLength(1);
	});

	it.each(['lang', 'dir'])('names no %s of its own', (attribute) => {
		// With a value or without one.
		expect(tags[0]).not.toMatch(new RegExp(`\\s${attribute}(\\s*=|\\s|/?>)`, 'i'));
	});
});
