// The document says which language it is in, and the hook that pins
// the session's locale is what tells it.
//
// `app.html` is one file for every locale, so the `lang` it was built
// with cannot be the reader's. A screen reader picks its voice by that
// attribute, the engine picks hyphenation and capitals by it, and with
// the wrong one every locale but one is read as another language. The
// hook runs once per page load, before any route renders, and a locale
// changed in Settings reloads the page, so it runs again.
//
// The hook is imported whole here, over stand-ins for what it reads:
// the preload bridge's `getConfigLocale`, the document's root element,
// and Paraglide's runtime, which under vitest is built as the server's
// and would ignore both. The stand-in keeps the runtime's own locale
// list and its own answer for a locale's direction, and holds the
// session's locale the way the real one does: what an earlier session
// stored, until `setLocale` changes it. What the real runtime does in
// the packaged app is the end-to-end suite's to see
// (electron/e2e/document-language.spec.ts).

import { afterEach, describe, expect, test, vi } from 'vitest';
import { locales } from '$lib/paraglide/runtime';

interface Root {
	lang: string;
	dir: string;
}

/** Load the hook as a fresh page would: `configLocale` in config.toml,
 *  `resolved` the locale Paraglide comes up with before the hook pins
 *  anything (an earlier session's, the system's, or the base one). */
async function boot(configLocale: string | null, resolved = 'en'): Promise<Root> {
	const root: Root = { lang: '', dir: '' };
	vi.resetModules();
	vi.doMock('$lib/paraglide/runtime', async () => {
		const real =
			await vi.importActual<typeof import('$lib/paraglide/runtime')>('$lib/paraglide/runtime');
		let current = resolved;
		return {
			locales: real.locales,
			getTextDirection: real.getTextDirection,
			getLocale: () => current,
			setLocale: (next: string) => {
				current = next;
			}
		};
	});
	vi.stubGlobal('window', { aniGui: { getConfigLocale: () => configLocale } });
	vi.stubGlobal('document', { documentElement: root });
	await import('./hooks.client');
	return root;
}

afterEach(() => {
	vi.doUnmock('$lib/paraglide/runtime');
	vi.unstubAllGlobals();
	vi.resetModules();
});

describe('the client hook', () => {
	test.each([...locales])('the document is in %s when config.toml names it', async (locale) => {
		// Whatever Paraglide had resolved, so the pin is what decides.
		const other = locales.find((l) => l !== locale) ?? locale;
		const root = await boot(locale, other);
		expect(root.lang).toBe(locale);
	});

	test.each([...locales])('every shipped locale reads left to right (%s)', async (locale) => {
		const root = await boot(locale);
		expect(root.dir).toBe('ltr');
	});

	test('with no locale in config.toml the document is in the locale Paraglide resolved', async () => {
		expect((await boot(null, 'es-419')).lang).toBe('es-419');
		expect((await boot(null)).lang).toBe('en');
	});

	test('a locale the build does not ship leaves the document in the one the session runs in', async () => {
		const root = await boot('xx-YY', 'pt-BR');
		expect(root).toEqual({ lang: 'pt-BR', dir: 'ltr' });
	});

	test('with no window there is no document to tell, and nothing throws', async () => {
		vi.resetModules();
		await expect(import('./hooks.client')).resolves.toBeDefined();
	});
});

// The first render waits for the faces the app ships: `init` walks the
// document's faces and loads each ($lib/design/load-faces). The walk
// loads only what is declared by then, and the faces are declared by
// the app's stylesheet ($lib/design/tokens.css). A stylesheet that only
// the root layout imports arrives with the layout, after `init` has
// run: under the dev server that is always so, and in a build only for
// as long as the static adapter happens to link the layout's styles
// into the page it serves. The walk then finds no face, the first page
// is laid out in the fallback faces, and what it measured there (the
// top bar's fold, a title's cut tooltip) stays measured in a face no
// longer drawn. So the hook brings the stylesheet itself, and it is
// evaluated before the walk. The packaged app's first render is
// electron/e2e/bundled-faces.spec.ts's to read.
describe('the faces the first render waits for', () => {
	afterEach(() => {
		vi.doUnmock('$lib/design/tokens.css');
		vi.doUnmock('$lib/design/load-faces');
	});

	test('are declared before the hook walks them', async () => {
		const order: string[] = [];
		vi.resetModules();
		vi.doMock('$lib/design/tokens.css', () => {
			order.push('declared');
			return {};
		});
		vi.doMock('$lib/design/load-faces', () => ({
			loadFaces: async () => {
				order.push('walked');
			}
		}));
		vi.stubGlobal('document', { documentElement: { lang: '', dir: '' }, fonts: {} });
		const hooks = await import('./hooks.client');
		await hooks.init();
		expect(order).toEqual(['declared', 'walked']);
	});
});
