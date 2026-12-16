// Acceptance: a Continue click when the backend cannot say where it goes.
//
// A Continue card's click asks the backend's steps route (`POST
// /api/availability/steps`) which episode it plays. The route answers
// on this machine, so it fails only while the backend is out of reach;
// the click asks again after short waits, and past them it used to let
// go of the card in silence. It says it could not check now, the card
// takes a click again, and that click plays once the backend answers.
//
// The steps reader is the app's own, asked again after waits shortened
// for the test (the same three waits, a few milliseconds each).

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
import { fakeSteps } from '../../src/test/steps-fake';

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
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(availabilitySteps, [5, 5, 5]) };
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type { AvailabilityBatchResponse, KitsuAnimeRef } from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { errorAnswer } from '../answers';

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
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

const SHOW = 'Trigun';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
const steps = { failing: true, asked: 0 };

beforeEach(() => {
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	steps.failing = true;
	steps.asked = 0;
	server.use(
		...homeHandlers({ history: [{ ep_no: '3', id: 'listing:trigun-1', title: SHOW }] }, [
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
			),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				steps.asked += 1;
				if (steps.failing) return errorAnswer(500);
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		])
	);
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

const resumeButton = () =>
	Array.from(target.querySelectorAll('button')).find((b) => b.textContent?.includes(SHOW)) ?? null;
/** The blocking overlay the page raises while a click works. */
const overlay = () => target.querySelector('[role="status"].backdrop');
const said = () => toastStore.items.map((t) => t.message);
/** The plays the clicks asked for, by the episode each names. */
const playsAsked = () =>
	FakeEventSource.instances.map((s) => new URL(s.url).searchParams.get('episode'));

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it: no steps answer kept from another case is
 *  taken again. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

afterEach(() => {
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

for (const on of [false, true]) {
	describe(`a Continue click whose question cannot be answered, with the switch ${on ? 'on' : 'off'}`, () => {
		it('says it could not check, frees the card, and plays on a click once the backend answers', async () => {
			switchState(on, 'card');
			app = mount(HomePage, { target });
			await until(
				() => resumeButton() !== null && steps.asked >= 4,
				'the card, its question failed'
			);
			resumeButton()!.click();
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the click to say so');
			expect(overlay()).toBeNull();
			expect(playsAsked()).toEqual([]);
			steps.failing = false;
			resumeButton()!.click();
			await until(() => playsAsked().length > 0, 'the play');
			expect(playsAsked()).toEqual(['4']);
		});
	});
}
