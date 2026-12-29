// The faces the app names are faces it ships.
//
// The type tokens name a display, a body and a mono face. Until they
// shipped with the app, every machine drew whatever it had installed
// under those names or further down the fallback chain: Noto on one
// Linux desktop, DejaVu on another (and on CI's runners), Cambria,
// Segoe UI and Consolas on Windows. Layout that fitted on one machine
// broke on the next, and nobody saw the faces the design was drawn in.
//
// So each face the tokens put first is declared with @font-face from a
// file in the app's own static folder, served with the app: no machine
// is asked for it by name, and nothing is fetched from the network for
// it. A face swaps in once loaded (`font-display: swap`) so text is never
// held invisible. Its licence ships beside it. The weights and styles
// covered are the ones the app's styles use: the display face upright
// and italic from 300 to 700, the body face upright from 400 to 700,
// the mono face upright at 400, 500, 600 and 700.
//
// That the packaged app's pages and its splash are drawn in these faces,
// on a machine with its own fonts and on one with DejaVu alone, is the
// end-to-end suite's to see (electron/e2e/bundled-faces.spec.ts).

import fs from 'node:fs';
import path from 'node:path';
import postcss from 'postcss';
import { describe, expect, test } from 'vitest';

const FRONTEND = path.resolve(__dirname, '..', '..', '..');
const STATIC = path.join(FRONTEND, 'static');
const TOKENS = path.join(FRONTEND, 'src', 'lib', 'design', 'tokens.css');

const root = postcss.parse(fs.readFileSync(TOKENS, 'utf8'));

/** The family a token names first, unquoted. */
function firstFamily(token: string): string {
	let value: string | null = null;
	root.walkDecls(token, (d) => {
		value = d.value;
	});
	if (value === null) throw new Error(`tokens.css declares no ${token}`);
	return (value as string)
		.split(',')[0]
		.trim()
		.replace(/^['"]|['"]$/g, '');
}

interface Face {
	family: string;
	style: string;
	weights: [number, number];
	display: string | null;
	urls: string[];
}

function faces(): Face[] {
	const out: Face[] = [];
	root.walkAtRules('font-face', (rule) => {
		const decl = (prop: string) => {
			let v: string | null = null;
			rule.walkDecls(prop, (d) => {
				v = d.value;
			});
			return v as string | null;
		};
		const weight = (decl('font-weight') ?? '400').split(/\s+/).map(Number);
		out.push({
			family: (decl('font-family') ?? '').replace(/^['"]|['"]$/g, ''),
			style: decl('font-style') ?? 'normal',
			weights: [weight[0], weight[weight.length - 1]],
			display: decl('font-display'),
			urls: [...(decl('src') ?? '').matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map((m) => m[1])
		});
	});
	return out;
}

const ROLES = [
	{ token: '--font-display', styles: { normal: [300, 700], italic: [300, 700] } },
	{ token: '--font-body', styles: { normal: [400, 700] } },
	{ token: '--font-mono', styles: { normal: [400, 500, 600, 700] } }
] as const;

describe('the faces the type tokens name first ship with the app', () => {
	for (const role of ROLES) {
		describe(role.token, () => {
			const family = firstFamily(role.token);
			const own = () => faces().filter((f) => f.family === family);

			test(`${family} is declared from the app's own files`, () => {
				expect(own().length, `an @font-face for ${family}`).toBeGreaterThan(0);
				for (const face of own()) {
					expect(face.urls.length, `${family} ${face.style}: a source`).toBeGreaterThan(0);
					for (const url of face.urls) {
						expect(url, `${family}: a file of the app's, not a host's`).toMatch(
							/^\/fonts\/[^/]+\.woff2$/
						);
						expect(fs.existsSync(path.join(STATIC, url)), `${url} is in static/`).toBe(true);
					}
				}
			});

			test(`${family} never holds text invisible while it loads`, () => {
				for (const face of own()) expect(face.display, `${family} ${face.style}`).toBe('swap');
			});

			for (const [style, need] of Object.entries(role.styles)) {
				test(`${family} covers the ${style} weights the app uses (${need.join(', ')})`, () => {
					const inStyle = own().filter((f) => f.style === style);
					for (const w of need) {
						expect(
							inStyle.some((f) => f.weights[0] <= w && w <= f.weights[1]),
							`${family} ${style} ${w}`
						).toBe(true);
					}
				});
			}

			test(`${family}'s licence ships beside it`, () => {
				const files = [...new Set(own().flatMap((f) => f.urls))].map((u) => path.basename(u));
				const dir = path.join(STATIC, 'fonts');
				const licences = fs
					.readdirSync(dir)
					.filter((n) => n.endsWith('.txt'))
					.map((n) => fs.readFileSync(path.join(dir, n), 'utf8'));
				expect(files.length).toBeGreaterThan(0);
				expect(
					licences.some(
						(text) =>
							text.includes('SIL Open Font License, Version 1.1') &&
							text.toLowerCase().includes(family.split(' ')[0].toLowerCase())
					),
					`an OFL text naming ${family} in static/fonts`
				).toBe(true);
			});
		});
	}
});
