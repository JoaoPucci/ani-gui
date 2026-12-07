// Acceptance: the row under the player keeps the show's title when the
// column is narrow.
//
// The row holds the show (poster, title, episode line) and, at its
// end, the controls: previous, current and next episode, the auto-play
// switch and the menu. The controls take the width they need and the
// show takes what is left. The column takes its width from the window's
// height as well as its width, so at the smallest window (960×600) it
// is 533px, and the controls alone were 444px in English and 544px in
// Russian: the title was cut to a letter, or gone, and in Russian the
// controls ran past the column's edge.
//
// So in a narrow column the controls give room back, in two steps, and
// stay on one line: first the auto-play switch shows its icon alone,
// then the previous and next buttons show their arrows alone. The
// current episode keeps its label throughout. A button that drops its
// label keeps its name, which is its `aria-label`, not its label's
// text, and says it under the mouse through its `title`.
//
// The mounted cases read what the page renders: each control's name,
// which labels can hide, and the tooltip the show's title and the
// episode's title each carry while cut and not while whole.
// happy-dom has no layout and no container queries, so how the row
// lays out is held as syntactic constraints on the page's style block,
// in the shape of the strip header's layout cases, read with postcss
// and Svelte's parser as tests/lint does. Whether the title really
// keeps its room, in every locale, is measured in the packaged app
// (electron/e2e/now-playing-fit.spec.ts).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import postcss, { type AtRule, type Rule } from 'postcss';
import { mount, unmount } from 'svelte';
import { parse } from 'svelte/compiler';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

vi.mock('$app/state', () => ({
	get page() {
		return page;
	}
}));
vi.mock('$app/navigation', () => ({
	goto: vi.fn(async () => {}),
	invalidateAll: vi.fn(async () => {}),
	beforeNavigate: vi.fn(),
	afterNavigate: vi.fn()
}));
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '42';
const TITLE = 'The Long Road Home: Second Season';

class SilentEventSource {
	url: string;
	constructor(url: string) {
		this.url = url;
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof SilentEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	g.EventSource = SilentEventSource;
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

function useHandlers() {
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: 12,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(
				Array.from({ length: 12 }, (_, i) => ({
					id: `ep-${i + 1}`,
					number: i + 1,
					relative_number: i + 1,
					canonical_title: `Episode ${i + 1}`,
					synopsis: null,
					thumbnail: null,
					length: 24,
					airdate: '2019-01-01',
					season_number: null
				}))
			)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: 12,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.post(`${API_BASE}/api/play/cache/evict`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([]))
	);
}

/** The page on episode 6 of twelve: a previous and a next to step to. */
async function mountOnEpisode6() {
	useHandlers();
	setUrl(`/play/${KITSU_ID}`, { session: 'session-fit', episode: '6', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await until(() => target.querySelector('.np-actions .ep-nav') !== null, 'the episode controls');
}

const controls = () =>
	Array.from(
		target.querySelectorAll<HTMLButtonElement>(
			'.np-actions > .ep-nav > button, ' + '.np-actions > button, .np-actions > .more-wrap > button'
		)
	);

const named = (label: string) => controls().find((b) => b.getAttribute('aria-label') === label);

describe('play route — the row under the player, its controls', () => {
	it('names each control that can drop its label, apart from that label', async () => {
		await mountOnEpisode6();
		const prev = named(m.play_episode_nav_previous_aria_label());
		const next = named(m.play_episode_nav_next_aria_label());
		const auto = named(m.play_auto_play_aria_label());
		for (const [what, button] of [
			['previous', prev],
			['next', next],
			['auto-play', auto]
		] as const) {
			expect(button, what).toBeDefined();
			// Its label is one marked span, which a narrow column hides…
			const labels = button!.querySelectorAll('.ep-btn-label');
			expect(labels.length, `${what}: one label that can hide`).toBe(1);
			expect(
				labels[0].textContent?.trim().length,
				`${what}: the label says something`
			).toBeGreaterThan(0);
			// …and what is left is its icon, drawn, with no words of its own.
			expect(button!.querySelector('svg'), `${what}: keeps an icon`).not.toBeNull();
			const rest = Array.from(button!.childNodes)
				.filter((n) => !(n instanceof Element && n.classList.contains('ep-btn-label')))
				.map((n) => n.textContent ?? '')
				.join('')
				.trim();
			expect(rest, `${what}: no words outside its label`).toBe('');
			// Under the mouse, a button showing its icon alone says what it
			// is, as the menu's button does.
			expect(
				button!.getAttribute('title')?.trim().length ?? 0,
				`${what}: a tooltip`
			).toBeGreaterThan(0);
		}
		expect(prev!.textContent).toContain(m.play_episode_nav_prev_label({ episode: '5' }));
		expect(next!.textContent).toContain(m.play_episode_nav_next_label({ episode: '7' }));
		expect(auto!.textContent).toContain(m.play_auto_play_label());
	});

	it('keeps the current episode’s label, which never hides', async () => {
		await mountOnEpisode6();
		const current = target.querySelector('.np-actions .ep-current-btn');
		expect(current?.textContent).toContain(m.play_episode_nav_current_label({ episode: '6' }));
		expect(current?.querySelector('.ep-btn-label')).toBeNull();
	});

	it('gives every control in the row a name', async () => {
		await mountOnEpisode6();
		const all = controls();
		// Previous, current, next, auto-play, more.
		expect(all).toHaveLength(5);
		for (const button of all) {
			const name = button.getAttribute('aria-label') ?? button.textContent?.trim() ?? '';
			expect(name.length, button.outerHTML.slice(0, 80)).toBeGreaterThan(0);
		}
	});

	// happy-dom lays nothing out, so the widths a label is read by are
	// given here: its content `LABEL_PX` wide, its box `room` wide. The
	// label is the one element carrying `cls`: the show's title, or the
	// episode's. Answers the label's text and its tooltip.
	const LABEL_PX = 260;
	async function labelWith(cls: string, room: number) {
		const widths = { scrollWidth: LABEL_PX, clientWidth: Math.min(LABEL_PX, room) };
		const real = new Map<string, PropertyDescriptor | undefined>();
		for (const [name, px] of Object.entries(widths)) {
			real.set(name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name));
			Object.defineProperty(HTMLElement.prototype, name, {
				configurable: true,
				get(this: Element) {
					return this.classList.contains(cls) ? px : 0;
				}
			});
		}
		try {
			await mountOnEpisode6();
			// The label is read once it holds the title.
			await new Promise((r) => setTimeout(r, 0));
			const labels = target.querySelectorAll(`.now-playing .${cls}`);
			expect(labels, `one .${cls} in the row`).toHaveLength(1);
			return {
				text: labels[0].textContent?.trim() ?? '',
				tooltip: labels[0].getAttribute('title')
			};
		} finally {
			for (const [name, was] of real) {
				if (was) Object.defineProperty(HTMLElement.prototype, name, was);
				else Reflect.deleteProperty(HTMLElement.prototype, name);
			}
		}
	}

	it('carries the whole title as a tooltip while the title is cut', async () => {
		expect(await labelWith('np-show', 120)).toEqual({ text: TITLE, tooltip: TITLE });
	});

	it('carries none while the title shows whole, where it would only repeat it', async () => {
		expect(await labelWith('np-show', LABEL_PX)).toEqual({ text: TITLE, tooltip: null });
	});

	// The episode's title sits on the line under it and is cut the same
	// way, at its own box.
	it("carries the episode's whole title as a tooltip while that is cut", async () => {
		expect(await labelWith('np-ep-title', 120)).toEqual({
			text: 'Episode 6',
			tooltip: 'Episode 6'
		});
	});

	it("carries none while the episode's title shows whole", async () => {
		expect(await labelWith('np-ep-title', LABEL_PX)).toEqual({
			text: 'Episode 6',
			tooltip: null
		});
	});
});

// — The style block.

const PAGE = resolve(process.cwd(), 'src/routes/play/[id]/+page.svelte');
const SOURCE = readFileSync(PAGE, 'utf8');
const AST = parse(SOURCE, { modern: true, filename: PAGE });
const SHEET = postcss.parse(AST.css!.content.styles);

/** The declarations of the top-level rule for exactly `selector`. */
function rule(selector: string): Record<string, string> {
	const found = SHEET.nodes.filter(
		(n): n is Rule => n.type === 'rule' && n.selector.replace(/\s+/g, ' ') === selector
	);
	expect(found.length, `one rule for ${selector}`).toBe(1);
	const out: Record<string, string> = {};
	found[0].walkDecls((d) => {
		out[d.prop] = d.value.replace(/\s+/g, ' ');
	});
	return out;
}

/** The container queries on the watch column, widest first: each
 *  one's width in rem, and the selectors it hides. */
function steps(): { rem: number; hidden: string[]; rules: Rule[] }[] {
	const queries = SHEET.nodes.filter(
		(n): n is AtRule => n.type === 'atrule' && n.name === 'container'
	);
	return queries
		.map((q) => {
			const width = /^watch-column \(max-inline-size: ([\d.]+)rem\)$/.exec(
				q.params.replace(/\s+/g, ' ')
			);
			const rules = (q.nodes ?? []).filter((n): n is Rule => n.type === 'rule');
			const hidden = rules
				.filter((r) =>
					r.some((d) => d.type === 'decl' && d.prop === 'display' && d.value === 'none')
				)
				.flatMap((r) => r.selectors.map((s) => s.replace(/\s+/g, ' ')));
			return width ? { rem: Number(width[1]), hidden, rules } : null;
		})
		.filter((s): s is NonNullable<typeof s> => s !== null)
		.sort((a, b) => b.rem - a.rem);
}

describe('play route — the row under the player, its layout', () => {
	it('lets the row ask how wide the column is', () => {
		expect(rule('.watch-column').container).toBe('watch-column / inline-size');
	});

	it('keeps the controls on one line and lets only the show shrink', () => {
		expect(rule('.now-playing')['flex-wrap']).toBe('nowrap');
		expect(rule('.np-actions').flex).toBe('0 0 auto');
		expect(rule('.np-link').flex).toBe('0 1 auto');
		for (const selector of ['.np-link', '.np-stack', '.np-show', '.np-meta', '.np-ep-title']) {
			expect(rule(selector)['min-inline-size'], selector).toBe('0');
		}
	});

	it('cuts a title that does not fit with an ellipsis, on one line', () => {
		const show = rule('.np-show');
		expect(show.overflow).toBe('hidden');
		expect(show['text-overflow']).toBe('ellipsis');
		expect(show['white-space']).toBe('nowrap');
	});

	it('gives room back in two steps: the auto-play label, then the neighbours’', () => {
		const [first, second, ...more] = steps();
		expect(more, 'two steps').toEqual([]);
		expect(first, 'a first step').toBeDefined();
		expect(second, 'a second step').toBeDefined();
		// The switch first: its label is the longest in every locale.
		expect(first.hidden).toEqual(['.ep-toggle .ep-btn-label']);
		// Then the buttons either side of the current episode.
		expect(second.hidden).toEqual(['.ep-nav .ep-btn-label']);
		expect(first.rem).toBeGreaterThan(second.rem);
		// The second step is in force at the smallest window, whose column
		// is 533px (33.3rem): (600 − the player's reserve) × 16/9.
		expect(second.rem).toBeGreaterThan(533 / 16);
	});

	it('draws a button that dropped its label as the menu’s icon button is drawn', () => {
		const icon = rule('.ep-icon-btn');
		const [first, second] = steps();
		expect(first, 'a first step').toBeDefined();
		expect(second, 'a second step').toBeDefined();
		const compact = (step: (typeof first)['rules'], selector: string) => {
			const found = step.find((r) =>
				r.selectors.map((s) => s.replace(/\s+/g, ' ')).includes(selector)
			);
			expect(found, selector).toBeDefined();
			const out: Record<string, string> = {};
			found!.walkDecls((d) => {
				out[d.prop] = d.value.replace(/\s+/g, ' ');
			});
			return out;
		};
		expect(compact(first.rules, '.ep-toggle')).toEqual(icon);
		expect(compact(second.rules, '.ep-nav .ep-btn:not(.ep-current-btn)')).toEqual(icon);
	});
});
