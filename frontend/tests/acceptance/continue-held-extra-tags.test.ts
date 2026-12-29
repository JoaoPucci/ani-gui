// Acceptance: a Continue card on a recap reads the show's listed
// extras as the backend does.
//
// A viewer left the recap 7.5 part-way, so the card leads back to it.
// With the video sources' switch on, the card is held when the show's
// check no longer lists the recap among its extras. The card read the
// tags with JavaScript's Number, the backend reads a decimal numeral
// once Unicode's space is trimmed, and the backend's reading is the
// decided one (tests/fixtures/tag-numbers): a "7.5" in a byte-order
// mark names no episode, so the recap is not listed and the card is
// held; a "7.5" beside U+0085 names 7.5, so the card plays it. With the
// switch off no card is held, whatever the tags.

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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { savePosition } from '../../src/lib/play/watch-position';
import { m } from '../../src/lib/paraglide/messages';

import type {
	AniErrorPayload,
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
	/** The play fails with `payload`, as the backend's stream says. */
	fail(payload: AniErrorPayload) {
		const ev = { data: wire<AniErrorPayload>(payload), type: 'error' } as unknown as MessageEvent;
		for (const h of this.listeners.error ?? []) h(ev);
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

function launchedWith(on: boolean) {
	(window as unknown as FlagsBridge).aniGui = { flags: { video_sources: on } };
}

/** The sources' offer: twelve episodes that play, and `tag` the one
 *  extra listed. */
function offer(tag: string): ShowOffer {
	return {
		available: true,
		episode_count: 12,
		extra_episodes: [tag],
		known_upto: 12,
		also_playable: [],
		withheld: [],
		joined: [],
		pending: false,
		revision: 'r12'
	};
}

/** Whether the show's check has been answered: a card is drawn before
 *  it lands, and whether it is held is known only after. */
let answered = false;

/** Home with one row, the recap 7.5 left part-way, each check of the
 *  show answered with `tag` its one extra: with the switch on, the
 *  sources' offer; with it off, the count alone. */
function mountRecap(tag: string, on: boolean) {
	launchedWith(on);
	answered = false;
	savePosition('1', 7.5, 600, 1420);
	server.use(
		...homeHandlers({ history: [{ ep_no: '7.5', id: 'row-1', title: SHOW }] }, [
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 12)])
			),
			http.post(`${API_BASE}/api/availability`, () => {
				answered = true;
				return HttpResponse.json<ShowOffer | AvailabilityResponse>(
					on
						? offer(tag)
						: availabilityAnswer({ available: true, episode_count: 12, extra_episodes: [tag] })
				);
			})
		])
	);
	app = mount(HomePage, { target });
}

const card = () => target.querySelector<HTMLButtonElement>('button.resume-card');
const text = () => card()?.textContent?.replace(/\s+/g, ' ').trim() ?? '';
const held = () =>
	card()?.classList.contains('resume-card-held') === true && text().includes(m.home_card_held());
const offers = (episode: number) => text().includes(m.home_resume_episode_label({ episode }));

/** Once the check has landed and Home has had time to read it. */
async function checked() {
	await vi.waitFor(() => expect(answered).toBe(true), { timeout: 8000 });
	await new Promise((r) => setTimeout(r, 200));
}

describe('a Continue card on a recap, with the video sources on', () => {
	it('is held when the only listed tag is the recap in a byte-order mark', async () => {
		mountRecap('\ufeff7.5', true);
		await vi.waitFor(() => expect(held()).toBe(true), { timeout: 8000 });
		expect(card()?.getAttribute('aria-label')).toBe(
			m.home_card_held_episode_aria({ title: SHOW, episode: '7.5' })
		);
	});

	it('plays when the listed tag is the recap beside U+0085', async () => {
		mountRecap('7.5\u0085', true);
		await checked();
		expect(offers(7.5)).toBe(true);
		expect(held()).toBe(false);
	});
});

describe('a Continue card on a recap, with the video sources off', () => {
	it.each(['\ufeff7.5', '7.5\u0085'])('is never held, the tag %j listed', async (tag) => {
		mountRecap(tag, false);
		await checked();
		expect(offers(7.5)).toBe(true);
		expect(held()).toBe(false);
	});
});
