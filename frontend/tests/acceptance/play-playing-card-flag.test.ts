// Acceptance: the playing episode's card says it is playing, in words
// where they fit and with a dot where they do not.
//
// The strip under the player shows five episode cards to a row, and the
// one playing carries a flag on its thumbnail: a "live" dot and the
// words ("Now playing", "En reproducción", "Assistindo agora", "Сейчас
// идёт"). The thumbnail is a fifth of the column, 97px at the smallest
// window, and the flag was a pill pinned to the thumbnail's end that
// grew toward its start: words wider than the thumbnail ran out past
// its edge and were cut there, mid-word ("ODUCCIÓN").
//
// Now the words show when they fit on one line beside the dot, and the
// dot shows alone, in a round pill, when they do not. Which of the two
// is on screen is the layout's doing, so the page renders both, always:
// the words, which are part of the card's name whether or not they are
// seen, and the dot, which says the words under the mouse.
//
// The mounted cases read what the page renders, in each locale.
// happy-dom has no layout, so how the flag picks between the two is
// held as syntactic constraints on the page's style block, read with
// postcss and Svelte's parser as tests/lint does. Whether the words
// really are whole or gone, in every locale and at every window, is
// measured in the packaged app (electron/e2e/small-window-labels.spec.ts).

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import postcss, { type Rule } from 'postcss';
import { mount, unmount } from 'svelte';
import { parse } from 'svelte/compiler';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';
import { locales, setLocale } from '../../src/lib/paraglide/runtime';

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
const TITLE = 'The Long Road Home';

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
	setLocale('en', { reload: false });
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

/** The page on episode 6 of twelve, its strip showing the cards. */
async function mountOnEpisode6() {
	useHandlers();
	setUrl(`/play/${KITSU_ID}`, { session: 'session-flag', episode: '6', kind: 'mp4' });
	app = mount(PlayPage, { target });
	await until(() => card(6) !== null && card(7) !== null, 'the episode cards');
}

const card = (n: number) =>
	target.querySelector<HTMLButtonElement>(`.ep-row li[data-ep-num="${n}"] button.ep-card`);

/** What a card is called: its text, less what is hidden from a screen
 *  reader. The cards carry no `aria-label`, so their content names them. */
function nameOf(button: HTMLElement): string {
	expect(button.getAttribute('aria-label'), 'named by its content').toBeNull();
	expect(button.getAttribute('aria-labelledby'), 'named by its content').toBeNull();
	const copy = button.cloneNode(true) as HTMLElement;
	for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
	return (copy.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('play route — the playing card’s flag', () => {
	for (const locale of locales) {
		it(`names the playing card as playing, and no other (${locale})`, async () => {
			setLocale(locale, { reload: false });
			await mountOnEpisode6();
			const words = m.play_episode_now_playing();
			expect(words.trim().length, 'the locale has the words').toBeGreaterThan(0);

			expect(nameOf(card(6)!)).toContain(words);
			// The rest of its name is still there: its number and its title.
			expect(nameOf(card(6)!)).toContain(m.play_episode_card_num({ episode: '6' }));
			expect(nameOf(card(6)!)).toContain('Episode 6');

			const others = Array.from(
				target.querySelectorAll<HTMLButtonElement>('.ep-row button.ep-card')
			).filter((b) => b !== card(6));
			expect(others.length, 'the row’s other cards').toBeGreaterThanOrEqual(4);
			for (const other of others) {
				expect(nameOf(other), other.textContent ?? '').not.toContain(words);
				expect(other.querySelector('.ep-card-thumb-flag'), 'no flag').toBeNull();
			}
		});

		it(`says the words under the mouse on the dot that stands for them (${locale})`, async () => {
			setLocale(locale, { reload: false });
			await mountOnEpisode6();
			const words = m.play_episode_now_playing();
			const flag = card(6)!.querySelector('.ep-card-thumb-flag');
			expect(flag, 'the flag').not.toBeNull();

			// The dot: drawn, wordless, not read out, and it says the words
			// as a tooltip, which is all a mouse gets where it shows alone.
			const dots = flag!.querySelectorAll('.ep-card-thumb-flag-dot');
			expect(dots.length, 'one dot').toBe(1);
			expect(dots[0].textContent?.trim()).toBe('');
			expect(dots[0].getAttribute('aria-hidden')).toBe('true');
			expect(dots[0].getAttribute('title')).toBe(words);

			// The words: one element, read out, with nothing between it and
			// the card that hides it from a screen reader.
			const said = flag!.querySelectorAll('.ep-card-thumb-flag-words');
			expect(said.length, 'the words, once').toBe(1);
			expect(said[0].textContent?.trim()).toBe(words);
			expect(said[0].closest('[aria-hidden="true"]'), 'the words are read out').toBeNull();
			// No tooltip that repeats words already on screen.
			expect(said[0].getAttribute('title')).toBeNull();
			expect(flag!.getAttribute('title')).toBeNull();
		});
	}
});

// — The style block.

const PAGE = resolve(process.cwd(), 'src/routes/play/[id]/+page.svelte');
const SOURCE = readFileSync(PAGE, 'utf8');
const AST = parse(SOURCE, { modern: true, filename: PAGE });
const SHEET = postcss.parse(AST.css!.content.styles);

/** The declarations of the top-level rules whose selector list holds
 *  `selector`, later ones over earlier. */
function declared(selector: string): Record<string, string> {
	const found = SHEET.nodes.filter(
		(n): n is Rule =>
			n.type === 'rule' && n.selectors.map((s) => s.replace(/\s+/g, ' ')).includes(selector)
	);
	expect(found.length, `a rule for ${selector}`).toBeGreaterThan(0);
	const out: Record<string, string> = {};
	for (const rule of found) {
		rule.each((d) => {
			if (d.type === 'decl') out[d.prop] = d.value.replace(/\s+/g, ' ');
		});
	}
	return out;
}

describe('play route — the playing card’s flag, its layout', () => {
	it('is a strip across the thumbnail that shows one line of a wrapping row', () => {
		const strip = declared('.ep-card-thumb-flag');
		expect(strip.position).toBe('absolute');
		// Across the thumbnail, both edges set: the words are measured
		// against the room there is, not against their own width.
		expect(strip['inset-inline']).toBe('var(--space-2)');
		expect(strip.display).toBe('flex');
		expect(strip['flex-wrap']).toBe('wrap');
		// One pill tall, and what wraps under that is not drawn.
		expect(strip['--flag-size']).toMatch(/^[\d.]+rem$/);
		expect(strip['block-size']).toBe('var(--flag-size)');
		expect(strip.overflow).toBe('clip');
		// The pills sit at the thumbnail's end.
		expect(strip['justify-content']).toBe('flex-end');
	});

	it('puts the wrapped line clear of everything the clip leaves drawn', () => {
		// The row's first line is as tall as its empty first item, nothing,
		// so the wrapped pill starts one row-gap down. The clip leaves the
		// strip and its margin drawn, and the pill's ring reaches 6px past
		// the pill.
		const strip = declared('.ep-card-thumb-flag');
		const tokens = postcss.parse(
			readFileSync(resolve(process.cwd(), 'src/lib/design/tokens.css'), 'utf8')
		);
		const px = (value: string) => {
			const token = /^var\((--space-\d+)\)$/.exec(value);
			const length = token ? tokenValue(token[1]) : value;
			const rem = /^([\d.]+)rem$/.exec(length);
			expect(rem, `${value} is a length in rem`).not.toBeNull();
			return Number(rem![1]) * 16;
		};
		const tokenValue = (name: string) => {
			let found = '';
			tokens.walkDecls(name, (d) => {
				if (d.parent?.type === 'rule' && (d.parent as Rule).selector === ':root') found = d.value;
			});
			expect(found, name).not.toBe('');
			return found;
		};
		const ring = 6;
		expect(declared('.ep-card-thumb-flag-words').animation).toMatch(/^now-playing-breathe /);
		expect(px(strip['row-gap'])).toBeGreaterThan(
			px(strip['--flag-size']) + px(strip['overflow-clip-margin']) + ring
		);
	});

	it('starts the row with an empty item, so a pill that does not fit wraps', () => {
		// A wrapping row never moves its first item down, however wide.
		const first = declared('.ep-card-thumb-flag::before');
		expect(first.content).toBe("''");
		expect(Object.keys(first), 'nothing that gives it a size').toEqual(['content']);
	});

	it('never shrinks or breaks the words: they fit whole, or they wrap away whole', () => {
		const words = declared('.ep-card-thumb-flag-words');
		expect(words.flex).toBe('none');
		expect(words['white-space']).toBe('nowrap');
		expect(words['block-size']).toBe('var(--flag-size)');
		// Over the dot's pill.
		expect(words.position).toBe('relative');
		for (const prop of ['overflow', 'text-overflow', 'max-inline-size', 'inline-size']) {
			expect(words[prop], prop).toBeUndefined();
		}
	});

	it('keeps the dot’s pill out of the row, under where the words’ pill ends', () => {
		const dot = declared('.ep-card-thumb-flag-dot');
		expect(dot.position).toBe('absolute');
		expect(dot['inset-block-start']).toBe('0');
		expect(dot['inset-inline-end']).toBe('0');
		// Round: as wide as it is tall.
		expect(dot['inline-size']).toBe('var(--flag-size)');
		expect(dot['block-size']).toBe('var(--flag-size)');
		expect(dot['border-radius']).toBe('var(--radius-pill)');
	});

	it('gives the ring to the words’ pill alone, so the two never double it', () => {
		// The round pill sits under the end of the words' pill: a ring of
		// its own would show through theirs.
		expect(declared('.ep-card-thumb-flag-dot').animation).toBeUndefined();
		const shared = SHEET.nodes.filter(
			(n): n is Rule =>
				n.type === 'rule' &&
				n.selectors.includes('.ep-card-thumb-flag-dot') &&
				n.selectors.includes('.ep-card-thumb-flag-words')
		);
		for (const both of shared) {
			both.each((d) => {
				if (d.type === 'decl') expect(d.prop, 'shared by both pills').not.toBe('animation');
			});
		}
	});

	it('offers no play glyph on the playing card, where the flag is', () => {
		expect(declared('.ep-card-current .ep-card-thumb-play')).toEqual({ display: 'none' });
	});

	it('draws each pill in the theme’s own colours, with an edge, under forced colours', () => {
		// A forced-colours theme drops a fill: the round pill would be a
		// bare dot on the picture.
		const forced: Record<string, Record<string, string>> = {};
		SHEET.walkAtRules('media', (media) => {
			if (media.params.replace(/\s+/g, ' ') !== '(forced-colors: active)') return;
			media.walkRules((rule) => {
				for (const selector of rule.selectors) {
					const into = (forced[selector.replace(/\s+/g, ' ')] ??= {});
					rule.each((d) => {
						if (d.type === 'decl') into[d.prop] = d.value.replace(/\s+/g, ' ');
					});
				}
			});
		});
		for (const pill of ['.ep-card-thumb-flag-words', '.ep-card-thumb-flag-dot']) {
			expect(forced[pill], pill).toMatchObject({
				'forced-color-adjust': 'none',
				border: '1px solid CanvasText',
				background: 'Canvas',
				color: 'CanvasText'
			});
			expect(forced[`${pill}::before`], `${pill}::before`).toMatchObject({
				background: 'Highlight'
			});
		}
		// The ring is the accent's, and the opt-out would bring it back;
		// the glow is the accent's too.
		expect(forced['.ep-card-thumb-flag-words']).toMatchObject({ animation: 'none' });
		expect(forced['.ep-card-thumb-flag']).toMatchObject({ filter: 'none' });
	});
});
