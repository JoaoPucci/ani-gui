// Acceptance: the topbar leaves the show's title its room.
//
// The topbar's row holds the breadcrumb (Home · the show · the
// episode), the search pill and the window's buttons. When the row
// runs short the search pill gives way first, down to its narrowest,
// and the breadcrumb takes whatever shortfall is left, by its longest
// label: the show's title, which ellipsises.
//
// The pill's narrowest was its content's, and a text field is twenty
// characters wide whatever it says: 350px and more of a 960px window,
// which left the title "Fr…" in Russian. Now the field is sized by its
// content, so an idle, empty pill is as wide as its placeholder needs.
// Focused, the pill keeps the room it had, for the query and for the
// results under it, or what a narrow window can spare. Left holding a
// query, as it is on every page reached from a search, it asks for
// twelve characters of it and no more.
//
// The mounted cases read what the components render: the pill marks
// itself as holding a query, which is what that rule hangs on,
// and a label carries its whole text as a tooltip while it is cut.
// happy-dom has no layout, so how the row shares its width is held as
// syntactic constraints on the two style blocks, read with postcss and
// Svelte's parser as tests/lint does. Whether the title really keeps
// its room, in every locale and at every window, is measured in the
// packaged app (electron/e2e/small-window-labels.spec.ts).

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

	it('grows the search pill from its narrowest and never shrinks it', () => {
		const pill = rule(LAYOUT, '.topbar-search');
		expect(pill.flex).toBe('1 0 0');
		// Its narrowest is its content's: no width of its own written here.
		expect(pill['min-inline-size']).toBeUndefined();
		expect(pill['inline-size']).toBeUndefined();
		expect(rem(pill['max-inline-size'])).toBeGreaterThan(0);
	});

	it('sizes the idle field by what it holds, so the pill’s narrowest is its placeholder’s', () => {
		const field = rule(LAYOUT, '.topbar-search input');
		expect(field['field-sizing']).toBe('content');
		// It takes the pill's spare room, and may be narrower than its
		// words when the pill is.
		expect(field.flex).toBe('1');
		expect(field['min-inline-size']).toBe('0');
		// Words wider than the field end in an ellipsis.
		expect(field['text-overflow']).toBe('ellipsis');
	});

	it('gives the focused pill the room it had, or what a narrow window can spare', () => {
		const focused = rule(LAYOUT, '.topbar-search:focus-within');
		// 22rem is the 350px the pill never went under before. Under 66rem
		// of window the floor comes down, so the trail's labels keep theirs
		// and the title its six rem, beside a three-digit episode too.
		expect(focused['min-inline-size']).toBe('min(22rem, calc(100vw - 44rem))');
		expect(22).toBeLessThanOrEqual(rem(rule(LAYOUT, '.topbar-search')['max-inline-size']));
	});

	it('asks the row for twelve characters of a query the field is left holding, and no more', () => {
		// Not the whole query: a page reached from a search still holds
		// it, and sized by it the pill would take the title's room back.
		const left = rule(LAYOUT, '.topbar-search-filled:not(:focus-within) input');
		expect(left).toEqual({ 'inline-size': '0', 'min-inline-size': '12ch' });
		// Holding a query is not by itself a reason to be wide.
		for (const node of LAYOUT.nodes) {
			if (node.type !== 'rule') continue;
			const sets = node.nodes.some((d) => d.type === 'decl' && d.prop === 'min-inline-size');
			if (!sets) continue;
			expect(
				node.selectors.filter((sel) => /^\.topbar-search-filled\s*$/.test(sel)),
				node.selector
			).toEqual([]);
		}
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
});
