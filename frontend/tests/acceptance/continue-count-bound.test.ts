// Acceptance: a Continue click whose count lookup never answers.
//
// A card with no exact count looks the count up as it is clicked, the
// card and every other one busy meanwhile. With the video sources on
// nothing in the backend bounds that lookup: the sources are asked one
// after another, each behind its site's pacer. Past the bound every
// check a viewer waits on has, the click lets go: its request is ended,
// nothing plays, and Home says it could not check, as it does for a
// held card's check again. With the switch off the backend bounds each
// provider walk at a minute, but a walk the click joins is given a
// minute of its own, so the click holds the same bound in both states.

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
	AvailabilityResponse,
	CreateSessionResponse,
	KitsuAnimeRef
} from '../../src/lib/api';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, sessionAnswer, wire } from '../answers';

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

/** The sources' offer once the click looks the count up: 1–10 play. */
function offer(): ShowOffer {
	return {
		available: true,
		episode_count: 10,
		extra_episodes: [],
		known_upto: 10,
		also_playable: [],
		withheld: [],
		joined: [],
		pending: false,
		revision: 'r10'
	};
}

/** Home with one row, watched to 4. The click's lookup (asked on the
 *  interactive lane) answers only once `answers` says so; the signal of
 *  each one asked is kept. */
function mountRow(answers: () => boolean, sourcesOn: boolean) {
	const lookups: AbortSignal[] = [];
	server.use(
		...homeHandlers({ history: [{ ep_no: '4', id: 'row-1', title: SHOW }], mode: 'sub' }, [
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 10)])
			),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const body = (await request.json()) as { background?: boolean };
				// The card's own check measures no count, so the click looks it up.
				if (body.background !== false)
					return HttpResponse.json<ShowOffer | AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: null })
					);
				lookups.push(request.signal);
				if (!answers()) await new Promise<never>(() => {});
				return HttpResponse.json<ShowOffer | AvailabilityResponse>(
					sourcesOn
						? offer()
						: availabilityAnswer({
								available: true,
								episode_count: 10,
								extra_episodes: [],
								episode_count_approximate: false
							})
				);
			}),
			http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
		])
	);
	app = mount(HomePage, { target });
	return lookups;
}

const card = () => target.querySelector<HTMLButtonElement>('button.resume-card');
const plays = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url, 'http://x').searchParams)
		.filter((p) => p.get('prefetch') === null);
const played = () => plays().map((p) => p.get('episode'));
const told = () => toastStore.items.map((t) => t.message);

describe.each([false, true])(
	'a Continue click whose count lookup never answers, with the switch on: %s',
	(sourcesOn) => {
		it('is let go past the bound, ends its request, says it could not check, and asks again on a click', async () => {
			(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: sourcesOn } };
			let answers = false;
			const lookups = mountRow(() => answers, sourcesOn);

			await vi.waitFor(() => expect(card()?.disabled).toBe(false), { timeout: 8000 });
			card()!.click();
			await vi.waitFor(() => expect(lookups.length).toBe(1), { timeout: 5000 });
			expect(told()).toEqual([]);
			await vi.waitFor(() => expect(told()).toContain(m.detail_ep_recheck_failed()), {
				timeout: 5000
			});
			expect(lookups[0].aborted).toBe(true);
			expect(card()!.disabled).toBe(false);
			expect(played()).toEqual([]);

			answers = true;
			card()!.click();
			await vi.waitFor(() => expect(played()).toEqual(['5']), { timeout: 8000 });
			expect(lookups.length).toBe(2);
		});
	}
);
