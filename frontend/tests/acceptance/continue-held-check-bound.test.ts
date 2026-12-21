// Acceptance: a held Continue card whose check again never answers.
//
// A click on a card that says "Can't be played right now" checks its show
// again, the card and every other held one busy meanwhile. A check the
// backend took and never answered kept them so for good. Past the check's
// bound the card can be clicked again, and Home says it could not check.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';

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

vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 900 }));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AvailabilityBatchResponse,
	CreateSessionResponse,
	KitsuAnimeRef
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { sessionAnswer, wire } from '../answers';

const SHOW = 'Cowboy Bebop';

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {}
	/** The play opens a session, as the backend's stream says. */
	done() {
		const session = sessionAnswer({
			session_id: 'session-5',
			media_url: `${API_BASE}/s/session-5/master.m3u8`,
			media_kind: 'hls'
		});
		const ev = {
			data: wire<CreateSessionResponse>(session),
			type: 'done'
		} as unknown as MessageEvent;
		for (const h of this.listeners.done ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	window.localStorage.clear();
	(window as unknown as FlagsBridge).aniGui = undefined;
});

/** The sources' offer: 1–4 play, 5 held back unless `back`, 6–10 play
 *  past it. */
function offer(back: boolean): ShowOffer {
	return {
		available: true,
		episode_count: back ? 10 : 4,
		extra_episodes: [],
		known_upto: 10,
		also_playable: back ? [] : [{ from: 6, to: 10 }],
		withheld: back ? [] : [{ from: 5, to: 5, reason: 'not_hosted_yet' }],
		joined: [],
		pending: false,
		revision: back ? 'r10' : 'r4'
	};
}

/** Home with one row, watched to 4. A check past what is kept answers
 *  only once `answers` says so, that 5 is back. Returns how many of
 *  those were asked. */
function mountRow(answers: () => boolean) {
	const again: boolean[] = [];
	server.use(
		...homeHandlers({ history: [{ ep_no: '4', id: 'row-1', title: SHOW }], mode: 'sub' }, [
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 10)])
			),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { bypass_cache?: boolean };
				if (body.bypass_cache !== true) return HttpResponse.json<ShowOffer>(offer(false));
				again.push(true);
				if (!answers()) await new Promise<never>(() => {});
				return HttpResponse.json<ShowOffer>(offer(true));
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
		])
	);
	app = mount(HomePage, { target });
	return again;
}

const card = () => target.querySelector<HTMLButtonElement>('button.resume-card');
const text = () => card()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const held = () =>
	card()?.classList.contains('resume-card-held') === true &&
	text().includes(m.home_card_held()) &&
	text().includes(m.detail_ep_held_again());
/** The card says it is checking. */
const checking = () => text().includes(m.home_card_held_checking());
const plays = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url, 'http://x').searchParams)
		.filter((p) => p.get('prefetch') === null);
const played = () => plays().map((p) => p.get('episode'));

describe('a held Continue card whose check never answers', () => {
	it('is let go past the bound, says it could not be checked, and checks again on a click', async () => {
		(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: true } };
		let answers = false;
		const again = mountRow(() => answers);

		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		card()!.click();
		await vi.waitFor(() => expect(checking()).toBe(true));
		await vi.waitFor(
			() => expect(toastStore.items.map((t) => t.message)).toContain(m.detail_ep_recheck_failed()),
			{ timeout: 5000 }
		);
		expect(checking()).toBe(false);
		expect(held()).toBe(true);
		expect(played()).toEqual([]);

		answers = true;
		card()!.click();
		await vi.waitFor(() => expect(played()).toEqual(['5']), { timeout: 8000 });
		expect(again).toEqual([true, true]);
	});
});
