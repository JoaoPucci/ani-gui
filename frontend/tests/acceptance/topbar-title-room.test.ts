// Acceptance: the topbar leaves the show's title its room.
//
// The topbar's row holds the breadcrumb (Home · the show · the
// episode), the search pill, an update badge, the download dock and a
// signed-in account's chip when there are any, and the window's
// buttons. The show's title is owed six rem of it, whatever its length
// (another label that gives way, six rem or all of itself where less).
// When the row runs short, the rest of it gives
// way in a set order until the title has that ($lib/topbar/fold, whose
// own tests hold the order and the arithmetic): the gaps narrow, the
// search's key hint goes, the account's chip shows its picture alone,
// and last the trail moves to a row of its own under the rest.
//
// The search pill is the window's width to say and nothing else's: it
// was sized from the trail beside it before, so a page landing, which
// names the show in the trail, narrowed it under the reader's eyes.
// Now it is as wide idle as focused or holding a query, and never
// narrower than its placeholder's words.
//
// The mounted cases read what the components render: the bar carries
// the fold's words, the pill marks itself as holding a query, and a
// label carries its whole text as a tooltip while it is cut. happy-dom
// has no layout, so how the row shares its width is held as syntactic
// constraints on the style blocks, read with postcss and Svelte's
// parser as tests/lint does. Whether the title really keeps its room,
// in every locale, face and window, with every item the row can hold,
// is measured in the packaged app (electron/e2e/topbar-crowded.spec.ts,
// and small-window-labels.spec.ts for the row a signed-out reader has).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import postcss, { type Rule } from 'postcss';
import { mount, unmount, createRawSnippet, flushSync } from 'svelte';
import { parse } from 'svelte/compiler';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { sessionHistory } from './session-history';
import { appConfig } from './home-handlers';

vi.mock('$app/state', () => ({
	get page() {
		return {
			get url() {
				return page.url;
			},
			get params() {
				return page.params;
			},
			get state() {
				return page.state;
			},
			get route() {
				return { id: page.url.pathname };
			}
		};
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn(),
	replaceState: vi.fn()
}));

import Layout from '../../src/routes/+layout.svelte';
import Breadcrumb from '../../src/lib/components/Breadcrumb.svelte';
import { trailState } from './trail-state.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import type { BreadcrumbSegment } from '../../src/lib/breadcrumb';
import type { Config, KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer } from '../answers';
import { m } from '../../src/lib/paraglide/messages';

const TITLE = "Frieren: Beyond Journey's End";

let target: HTMLElement;
let mounted: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	(window as unknown as { aniGui: unknown }).aniGui = {
		apiBase: API_BASE,
		account: { getToken: async () => ({ ok: false, kind: 'not_found' }) }
	};
	server.use(
		http.get(`${API_BASE}/api/update-check`, () => errorAnswer(503)),
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([]))
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	if (mounted) unmount(mounted);
	mounted = null;
	// Let the layout's last reads settle before the next case.
	for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
	target.remove();
	(window as unknown as { aniGui?: unknown }).aniGui = undefined;
});

describe('the topbar — the label that gives way', () => {
	// happy-dom lays nothing out, so the widths a label is read by are
	// given here: nine px a letter of content, and a box as wide as
	// the content, or as `room` where the label is the long title.
	let room = Infinity;
	const WIDTHS = ['scrollWidth', 'clientWidth'] as const;
	const real = new Map<string, PropertyDescriptor | undefined>();
	beforeEach(() => {
		room = Infinity;
		const content = (el: Element) => (el.textContent ?? '').trim().length * 9;
		for (const name of WIDTHS) {
			real.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
		}
		Object.defineProperty(HTMLElement.prototype, 'scrollWidth', {
			configurable: true,
			get(this: Element) {
				return content(this);
			}
		});
		Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
			configurable: true,
			get(this: Element) {
				return Math.min(content(this), room);
			}
		});
	});
	afterEach(() => {
		for (const name of WIDTHS) {
			const was = real.get(name);
			if (was) Object.defineProperty(HTMLElement.prototype, name, was);
			else Reflect.deleteProperty(HTMLElement.prototype, name);
		}
	});

	function trail(segments: BreadcrumbSegment[]) {
		mounted = mount(Breadcrumb, { target, props: { segments } });
		// The labels are read once mounted, in an effect.
		flushSync();
		return Array.from(target.querySelectorAll<HTMLElement>('ol > li:not(.sep)')).map((li) => ({
			yields: li.classList.contains('yields'),
			label: li.querySelector<HTMLElement>('a, span')!
		}));
	}

	it('carries the show’s whole title as a tooltip while the title is cut', () => {
		room = 100;
		const labels = trail([
			{ label: 'Home', href: '/' },
			{ label: TITLE, href: '/anime/1' },
			{ label: 'Ep 6' }
		]);
		expect(labels.map((l) => l.yields)).toEqual([false, true, false]);
		expect(labels[1].label.textContent?.trim()).toBe(TITLE);
		expect(labels[1].label.getAttribute('title')).toBe(TITLE);
		// The short labels show whole, and say nothing twice.
		expect(labels[0].label.getAttribute('title')).toBeNull();
		expect(labels[2].label.getAttribute('title')).toBeNull();
	});

	it('carries it on a show’s own page too, where the title is the page', () => {
		room = 100;
		const labels = trail([{ label: 'Home', href: '/' }, { label: TITLE }]);
		expect(labels.map((l) => l.yields)).toEqual([false, true]);
		expect(labels[1].label.getAttribute('aria-current')).toBe('page');
		expect(labels[1].label.getAttribute('title')).toBe(TITLE);
		expect(labels[0].label.getAttribute('title')).toBeNull();
	});

	it('gives a title that shows whole no tooltip', () => {
		const labels = trail([
			{ label: 'Home', href: '/' },
			{ label: TITLE, href: '/anime/1' },
			{ label: 'Ep 6' }
		]);
		expect(labels.map((l) => l.yields)).toEqual([false, true, false]);
		expect(labels.map((l) => l.label.getAttribute('title'))).toEqual([null, null, null]);
	});

	it('follows a label whose text changes in place, as a show’s does once it loads', async () => {
		// Home · Anime while the show loads, then its title in the same
		// label. Nothing resizes here, so the tooltip comes from reading
		// the label once it holds the new text.
		room = 100;
		trailState.segments = [{ label: 'Home', href: '/' }, { label: 'Anime' }];
		mounted = mount(Breadcrumb, {
			target,
			props: {
				get segments() {
					return trailState.segments;
				}
			}
		});
		flushSync();
		const page = () => target.querySelector<HTMLElement>('ol > li.current span')!;
		expect(page().textContent?.trim()).toBe('Anime');
		expect(page().getAttribute('title')).toBeNull();

		trailState.segments = [{ label: 'Home', href: '/' }, { label: TITLE }];
		flushSync();
		await Promise.resolve();
		expect(page().textContent?.trim()).toBe(TITLE);
		expect(page().getAttribute('title')).toBe(TITLE);

		// And back to a text that fits.
		trailState.segments = [{ label: 'Home', href: '/' }, { label: 'Anime' }];
		flushSync();
		await Promise.resolve();
		expect(page().getAttribute('title')).toBeNull();
	});

	it('gives the widest label of a short trail none either', () => {
		const labels = trail([{ label: 'Home', href: '/' }, { label: 'Settings' }]);
		expect(labels.map((l) => l.yields)).toEqual([false, true]);
		expect(labels.map((l) => l.label.getAttribute('title'))).toEqual([null, null]);
	});
});

describe('the topbar — the fold, mounted', () => {
	it('carries the steps it took and its rows on the bar, beside the sentinel it reads the width by', async () => {
		sessionHistory.install('/');
		try {
			const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
			mounted = mount(Layout, { target, props: { children } });
			for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
			const bar = target.querySelector<HTMLElement>('header.topbar')!;
			// Nothing is laid out here, so nothing is short: no step, one row.
			expect(bar.dataset.fold).toBe('');
			expect(bar.dataset.rows).toBe('1');
			const measure = bar.querySelector('.topbar-measure');
			expect(measure?.getAttribute('aria-hidden')).toBe('true');
			// The placeholder's words, under the field, for the pill's width.
			const field = bar.querySelector<HTMLInputElement>('.topbar-search input')!;
			const sizer = bar.querySelector('.topbar-search-sizer')!;
			expect(sizer.textContent).toBe(field.placeholder);
			expect([m.app_search_placeholder(), m.app_search_refine_placeholder()]).toContain(
				field.placeholder
			);
			expect(sizer.getAttribute('aria-hidden')).toBe('true');
		} finally {
			sessionHistory.uninstall();
		}
	});
});

describe('the topbar — the search pill holding a query', () => {
	it('marks itself as holding a query while it holds one, and not after', async () => {
		sessionHistory.install('/');
		try {
			const children = createRawSnippet(() => ({ render: () => '<div></div>' }));
			mounted = mount(Layout, { target, props: { children } });
			for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
			const pill = target.querySelector<HTMLElement>('.topbar-search');
			const field = pill?.querySelector<HTMLInputElement>('input');
			expect(pill, 'the search pill').not.toBeNull();
			expect(field, 'its field').not.toBeNull();
			expect(pill!.classList.contains('topbar-search-filled'), 'empty at first').toBe(false);

			const type = (text: string) => {
				field!.value = text;
				field!.dispatchEvent(new Event('input', { bubbles: true }));
				flushSync();
			};
			type('fr');
			expect(pill!.classList.contains('topbar-search-filled'), 'holding "fr"').toBe(true);
			// Blank is not a query.
			type('   ');
			expect(pill!.classList.contains('topbar-search-filled'), 'holding spaces').toBe(false);
			type('');
			expect(pill!.classList.contains('topbar-search-filled'), 'emptied').toBe(false);
		} finally {
			sessionHistory.uninstall();
		}
	});
});

// — The style blocks.

/** The top-level rules of a component's style block. */
function sheetOf(file: string) {
	const source = readFileSync(resolve(process.cwd(), file), 'utf8');
	const ast = parse(source, { modern: true, filename: file });
	return postcss.parse(ast.css!.content.styles);
}

/** The declarations of `sheet`'s top-level rules for exactly these
 *  selectors, later ones over earlier. */
function rule(sheet: postcss.Root, ...selectors: string[]): Record<string, string> {
	const wanted = [...selectors].sort().join(', ');
	const found = sheet.nodes.filter(
		(n): n is Rule =>
			n.type === 'rule' &&
			n.selectors
				.map((s) => s.replace(/\s+/g, ' '))
				.sort()
				.join(', ') === wanted
	);
	expect(found.length, `a rule for ${wanted}`).toBeGreaterThan(0);
	const out: Record<string, string> = {};
	for (const one of found) {
		one.each((d) => {
			if (d.type === 'decl') out[d.prop] = d.value.replace(/\s+/g, ' ');
		});
	}
	return out;
}

const rem = (value: string | undefined) => {
	const read = /^([\d.]+)rem$/.exec(value ?? '');
	expect(read, `${value} is a length in rem`).not.toBeNull();
	return Number(read![1]);
};

describe('the topbar — how the row shares its width', () => {
	const LAYOUT = sheetOf('src/routes/+layout.svelte');
	const CRUMBS = sheetOf('src/lib/components/Breadcrumb.svelte');
	const CHIP = sheetOf('src/lib/components/AccountChip.svelte');
	const TOKENS = postcss.parse(
		readFileSync(resolve(process.cwd(), 'src/lib/design/tokens.css'), 'utf8')
	);

	it('holds the search pill at the width the window gives it, whatever the trail beside it says', () => {
		const pill = rule(LAYOUT, '.topbar-search');
		// 22rem, the room the focused pill always had; under 66rem of
		// window what is left past 44rem; from 90rem of window growing
		// with it, to 32rem at 100rem. Neither grown into the row's spare
		// room nor shrunk to make the trail's.
		expect(pill['--search-basis']).toBe(
			'min(calc(100vw - 44rem), clamp(22rem, calc(100vw - 68rem), 32rem))'
		);
		expect(pill.flex).toBe('0 0 var(--search-basis)');
		expect(pill['margin-inline-start']).toBe('auto');
		// No width of its own past that: its automatic minimum, its
		// placeholder's words, is the one floor under it.
		for (const prop of ['min-inline-size', 'inline-size', 'max-inline-size', 'flex-grow']) {
			expect(pill[prop], prop).toBeUndefined();
		}
	});

	it('keeps the pill as wide focused, and holding a query, as idle', () => {
		const SIZING = /^(min-|max-)?inline-size$|^flex(-basis|-grow|-shrink)?$|^field-sizing$/;
		for (const node of LAYOUT.nodes) {
			if (node.type !== 'rule') continue;
			const sizes = node.nodes.some((d) => d.type === 'decl' && SIZING.test(d.prop));
			if (!sizes) continue;
			const states = node.selectors.filter((sel) =>
				/topbar-search(:focus-within|-filled)|:focus/.test(sel)
			);
			expect(states, node.selector).toEqual([]);
		}
	});

	it('is never narrower than its placeholder: the words lie under the field, drawn nowhere', () => {
		const field = rule(LAYOUT, '.topbar-search-field');
		expect(field.display).toBe('grid');
		expect(rule(LAYOUT, '.topbar-search-field > *')['grid-area']).toBe('1 / 1');
		const sizer = rule(LAYOUT, '.topbar-search-sizer');
		expect(sizer.visibility).toBe('hidden');
		expect(sizer['white-space']).toBe('nowrap');
		expect(sizer['block-size']).toBe('0');
		// A box that clips would count for no width in the cell's least.
		expect(sizer.overflow).toBeUndefined();
		// The placeholder's own face and weight.
		expect(sizer['font-family']).toBe('var(--font-body)');
		expect(sizer['font-size']).toBe('var(--type-body)');
		expect(sizer['font-weight']).toBe('400');
		const input = rule(LAYOUT, '.topbar-search input');
		expect(input['inline-size']).toBe('100%');
		expect(input['min-inline-size']).toBe('0');
		expect(input['text-overflow']).toBe('ellipsis');
		// Sized by its content, the field held the pill as wide as what it
		// held, and the title gave the room back.
		expect(input['field-sizing']).toBeUndefined();
	});

	it('lets only the trail give way by shrinking: every other item holds or folds in its turn', () => {
		expect(rule(LAYOUT, '.topbar > :global(:not(.crumbs))')['flex-shrink']).toBe('0');
	});

	it('lets the trail give way, by one label, which ellipsises on one line', () => {
		expect(rule(CRUMBS, '.crumbs')['min-inline-size']).toBe('0');
		expect(rule(CRUMBS, 'ol')['min-inline-size']).toBe('0');
		const label = rule(CRUMBS, 'li');
		expect(label['flex-shrink']).toBe('0');
		expect(label['min-inline-size']).toBe('0');
		expect(rule(CRUMBS, 'li.yields')['flex-shrink']).toBe('1');
		const text = rule(CRUMBS, 'li a', 'li.current span');
		expect(text.overflow).toBe('hidden');
		expect(text['text-overflow']).toBe('ellipsis');
		expect(text['white-space']).toBe('nowrap');
	});

	it('draws each step of the fold: the gaps, the key hint, the chip, the second row', () => {
		expect(rule(LAYOUT, ":global(.topbar[data-fold~='gap'])").gap).toBe('var(--space-3)');
		// The hint goes, and its room goes to the row, not to the field.
		expect(rule(LAYOUT, ":global(.topbar[data-fold~='hint']) .topbar-search-hint").display).toBe(
			'none'
		);
		expect(rule(LAYOUT, ":global(.topbar[data-fold~='hint']) .topbar-search")['flex-basis']).toBe(
			'calc(var(--search-basis) - var(--search-hint-room))'
		);
		expect(rule(LAYOUT, '.topbar-search')['--search-hint-room']).toBe(
			'calc(1.5rem + var(--space-3))'
		);
		expect(rule(LAYOUT, '.topbar-search-hint')['min-inline-size']).toBe('1.5rem');
		expect(rule(LAYOUT, '.topbar-search').gap).toBe('var(--space-3)');
		// The chip keeps its picture and gives up the name.
		expect(rule(CHIP, ":global(.topbar[data-fold~='chip']) .account-chip-name").display).toBe(
			'none'
		);
		// The trail on its own row, last as drawn and first as read.
		const two = rule(LAYOUT, ":global(.topbar[data-fold~='tworows'])");
		expect(two['flex-wrap']).toBe('wrap');
		const trail = rule(LAYOUT, ":global(.topbar[data-fold~='tworows'] > .crumbs)");
		expect(trail.order).toBe('10');
		// The pill takes all the first row's room the trail left, from the
		// bar's leading edge, where the trail under it starts.
		const pill = rule(LAYOUT, ":global(.topbar[data-fold~='tworows']) .topbar-search");
		expect(pill['flex-grow']).toBe('1');
		expect(pill['max-inline-size']).toBeUndefined();
		expect(trail.flex).toBe('1 0 100%');
		// On its own row the title is cut by the row's end alone, not by
		// the cap that keeps it off the pill on a shared row.
		expect(
			rule(
				CRUMBS,
				":global(.topbar[data-fold~='tworows']) li a",
				":global(.topbar[data-fold~='tworows']) li.current span"
			)['max-inline-size']
		).toBe('none');
	});

	it('says the results are being read where the key hint said it, in the icon once the hint is folded', () => {
		const glyph = rule(
			LAYOUT,
			":global(.topbar[data-fold~='hint']) .topbar-search-reading .topbar-search-icon > :global(*)"
		);
		expect(glyph.visibility).toBe('hidden');
		const busy = rule(
			LAYOUT,
			":global(.topbar[data-fold~='hint']) .topbar-search-reading .topbar-search-icon::after"
		);
		expect(busy.content).toBe("'…'");
	});

	it('lays the page out under a bar of two rows as under one, by the second row’s height', () => {
		const two = rule(LAYOUT, ":global(html:has(.topbar[data-rows='2']))")['--topbar-row-two'];
		// The row gap, and the trail's height (its block padding and its
		// back chevron's box, the tallest thing in it) less its pull back
		// into the bar's padding. The packaged app measures the same
		// (electron/e2e/topbar-crowded.spec.ts).
		const space = (v: string) => ({ 'var(--space-2)': 0.5, 'var(--space-4)': 1 })[v] ?? rem(v);
		const [padTop, , padBottom] = rule(CRUMBS, '.crumbs').padding.split(' ');
		const trailHeight = rem(padTop) + rem(padBottom) + rem(rule(CRUMBS, '.up')['block-size']);
		const gap = space(rule(LAYOUT, ":global(.topbar[data-fold~='tworows'])")['row-gap']);
		const pull = rule(LAYOUT, ":global(.topbar[data-fold~='tworows'] > .crumbs)")[
			'margin-block-end'
		];
		expect(pull).toBe('calc(-1 * var(--space-2))');
		expect(rem(two)).toBeCloseTo(gap + trailHeight - 0.5, 5);
		expect(rule(LAYOUT, '.shell')['--topbar-h']).toBe('calc(4.5rem + var(--topbar-row-two, 0rem))');
		const html = TOKENS.nodes.find((n): n is Rule => n.type === 'rule' && n.selector === 'html');
		const padding = html?.nodes.find(
			(d) => d.type === 'decl' && d.prop === 'scroll-padding-block'
		) as postcss.Declaration | undefined;
		expect(padding?.value).toBe('calc(6.5rem + var(--topbar-row-two, 0rem)) var(--space-3)');
	});
});
