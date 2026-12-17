// Acceptance: a Continue click when the backend cannot say where it goes.
//
// A Continue card's click asks the backend's steps route (`POST
// /api/availability/steps`) which episode it plays. The route answers
// on this machine, so it fails only while the backend is out of reach;
// the click asks again after short waits, and past them it used to let
// go of the card in silence. It says it could not check now, the card
// takes a click again, and that click plays once the backend answers.
//
// The card's own drawing reads the same question for every card, and
// past its failure the card no longer sits as a skeleton: it draws what
// it knows, the show's poster and the row's title, names no episode,
// and says it could not check. A backend that takes the question and
// never answers is given up once each ask has waited its bound, and
// reads the same.
//
// The steps reader is the app's own, asked again after waits shortened
// for the test (the same three waits, a few milliseconds each), each ask
// bounded by a wait a case may shorten too.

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
const stepsBound = vi.hoisted(() => ({ ms: 60_000 }));
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	type Reader = typeof real.askSteps;
	const askSteps: Reader = (asks, opts) =>
		real.askedAgain(real.bounded(availabilitySteps, stepsBound.ms), [5, 5, 5])(asks, opts);
	return { ...real, askSteps };
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AvailabilityBatchResponse,
	AvailabilityResponse,
	KitsuAnimeRef
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer } from '../answers';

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
const steps = { failing: true, hanging: false, asked: 0 };

beforeEach(() => {
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	steps.failing = true;
	steps.hanging = false;
	steps.asked = 0;
	stepsBound.ms = 60_000;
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
				if (steps.hanging) await new Promise<never>(() => {});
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
/** Whether the card is drawn from what it knows: not loading, its
 *  artwork and lines settled, the row's title, no episode, and the line
 *  saying it could not check. */
function drawnUnanswered(card: HTMLButtonElement): boolean {
	return (
		card.getAttribute('aria-busy') !== 'true' &&
		card.querySelector('[data-look="pending"]') === null &&
		card.querySelector('.resume-line-skeleton') === null &&
		(card.textContent ?? '').includes(m.detail_play_unchecked())
	);
}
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

		it('draws the card from what it knows once its question failed, naming no episode', async () => {
			switchState(on, 'card-drawn');
			app = mount(HomePage, { target });
			await until(
				() => resumeButton() !== null && steps.asked >= 4,
				'the card, its question failed'
			);
			await until(() => drawnUnanswered(resumeButton()!), 'the card drawn from what it knows');
			const card = resumeButton()!;
			expect(card.querySelector('.resume-show')?.textContent).toBe(SHOW);
			expect(card.textContent).not.toContain(m.home_resume_ep_key());
			expect(card.textContent).not.toMatch(/\d/);
			expect(card.textContent).toContain(m.detail_ep_held_again());
		});

		it("leaves a card whose check is out waiting, whatever another card's question answered", async () => {
			// A second card, of another show, whose check is held: it asks
			// nothing yet, so the first card's failed question says nothing
			// about it.
			switchState(on, 'card-unchecked');
			const OTHER = 'Cowboy Bebop';
			let releaseCheck!: () => void;
			const checkHeld = new Promise<void>((r) => (releaseCheck = r));
			server.use(
				...homeHandlers(
					{
						history: [
							{ ep_no: '3', id: 'listing:trigun-1', title: SHOW },
							{ ep_no: '2', id: 'listing:bebop-1', title: OTHER }
						]
					},
					[
						http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
							const { query } = (await request.json()) as { query?: string };
							return HttpResponse.json<KitsuAnimeRef[]>([
								(query ?? '').includes('Cowboy')
									? kitsuRef('2', OTHER, 26)
									: kitsuRef('1', SHOW, 26)
							]);
						}),
						http.post(`${API_BASE}/api/availability`, async ({ request }) => {
							const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
							if (kitsu_id === '2') await checkHeld;
							return HttpResponse.json<AvailabilityResponse>(
								availabilityAnswer({ available: true, episode_count: 26 })
							);
						})
					]
				)
			);
			const card = (title: string) =>
				Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
					b.textContent?.includes(title)
				) ?? null;
			app = mount(HomePage, { target });
			await until(() => card(SHOW) !== null && card(OTHER) !== null, 'both cards');
			await until(() => drawnUnanswered(card(SHOW)!), "the first card's failed question");
			const other = card(OTHER)!;
			expect(other.textContent).not.toContain(m.detail_play_unchecked());
			expect(other.getAttribute('aria-busy')).toBe('true');
			releaseCheck();
		});

		it('keeps the artwork of a card that could not be asked while it is asked again, until its answer lands', async () => {
			// The first card's question fails; the second card's check then
			// lands, and the page asks its one question again, for both,
			// held until `releaseAsk`.
			switchState(on, 'card-recovering');
			const OTHER = 'Cowboy Bebop';
			let releaseCheck!: () => void;
			const checkHeld = new Promise<void>((r) => (releaseCheck = r));
			server.use(
				...homeHandlers(
					{
						history: [
							{ ep_no: '3', id: 'listing:trigun-1', title: SHOW },
							{ ep_no: '2', id: 'listing:bebop-1', title: OTHER }
						]
					},
					[
						http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
							const { query } = (await request.json()) as { query?: string };
							return HttpResponse.json<KitsuAnimeRef[]>([
								(query ?? '').includes('Cowboy')
									? kitsuRef('2', OTHER, 26)
									: kitsuRef('1', SHOW, 26)
							]);
						}),
						http.post(`${API_BASE}/api/availability`, async ({ request }) => {
							const { kitsu_id } = (await request.json()) as { kitsu_id?: string };
							if (kitsu_id === '2') await checkHeld;
							return HttpResponse.json<AvailabilityResponse>(
								availabilityAnswer({ available: true, episode_count: 26 })
							);
						})
					]
				)
			);
			const card = (title: string) =>
				Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
					b.textContent?.includes(title)
				) ?? null;
			const lookOf = (title: string) =>
				card(title)?.querySelector('.resume-poster')?.getAttribute('data-look') ?? null;
			app = mount(HomePage, { target });
			await until(() => card(SHOW) !== null && card(OTHER) !== null, 'both cards');
			await until(() => drawnUnanswered(card(SHOW)!), "the first card's failed question");
			const drawn = lookOf(SHOW);
			expect(drawn).not.toBe('pending');
			const looks: (string | null)[] = [];
			const observer = new MutationObserver(() => looks.push(lookOf(SHOW)));
			observer.observe(target, { subtree: true, childList: true, attributes: true });
			let releaseAsk!: () => void;
			const askHeld = new Promise<void>((r) => (releaseAsk = r));
			let askedAgain = false;
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async () => {
					askedAgain = true;
					await askHeld;
				})
			);
			steps.failing = false;
			releaseCheck();
			await until(() => askedAgain, 'the question asked again');
			await new Promise((r) => setTimeout(r, 100));
			expect(card(SHOW)!.textContent).not.toContain(m.detail_play_unchecked());
			expect(lookOf(SHOW)).toBe(drawn);
			releaseAsk();
			await until(
				() => card(SHOW)!.getAttribute('aria-busy') !== 'true' && !drawnUnanswered(card(SHOW)!),
				'the first card to name its answer'
			);
			observer.disconnect();
			expect(looks).not.toContain('pending');
		});

		it('draws the card from what it knows when the backend never answers, and its click says so', async () => {
			switchState(on, 'card-hung');
			stepsBound.ms = 50;
			steps.hanging = true;
			app = mount(HomePage, { target });
			await until(
				() => resumeButton() !== null && drawnUnanswered(resumeButton()!),
				'the card drawn from what it knows'
			);
			expect(steps.asked).toBeGreaterThanOrEqual(4);
			resumeButton()!.click();
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the click to say so');
			expect(overlay()).toBeNull();
			expect(playsAsked()).toEqual([]);
			steps.hanging = false;
			steps.failing = false;
			resumeButton()!.click();
			await until(() => playsAsked().length > 0, 'the play');
			expect(playsAsked()).toEqual(['4']);
		});
	});
}
