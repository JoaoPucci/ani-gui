// Acceptance: a Continue card names only the answer to the question it
// asks now.
//
// Where a Continue card goes is the backend's answer to the steps route
// (`POST /api/availability/steps`), asked with the count the card draws
// with: the show's count as Kitsu gives it once the card is matched,
// then the source's once the card's check answers. The two can lead to
// different episodes: a show Kitsu counts 12 episodes of and the source
// 10, watched to 10, goes on to 11 by Kitsu's count and replays 10 by
// the source's. While the question with the source's count is out, the
// card does not name 11, the answer to a question it no longer asks: it
// reads as it does before its answer, and names 10 once that lands.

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
// The app's steps reader, asked again after waits shortened for the
// test (the same three waits, a few milliseconds each), so a question
// that fails is given up within a case.
vi.mock('$lib/availability/steps-ask', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/availability/steps-ask')>();
	const { availabilitySteps } = await import('$lib/api');
	return { ...real, askSteps: real.askedAgain(real.bounded(availabilitySteps), [5, 5, 5]) };
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type { AvailabilityResponse, KitsuAnimeRef } from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const SHOW = 'Counted Card';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The card's cell, whatever it draws. */
const card = () => target.querySelector<HTMLElement>('.resume-cell');
/** The card's button: a matched card is one. */
const cardButton = () => target.querySelector<HTMLButtonElement>('.resume-cell button.resume-card');
/** Whether the card names `episode`. */
const names = (episode: number) =>
	card()?.textContent?.includes(m.home_resume_episode_label({ episode })) ?? false;

/** Home with one history row, watched to 10, of a show Kitsu counts 12
 *  episodes of and the source 10. The card's check is held until
 *  `releaseCount`, and the answer to a question asked with the source's
 *  count until `releaseCounted`. */
function serveRow(kitsuId: string) {
	const caps: (number | null | undefined)[] = [];
	let releaseCount!: () => void;
	const countHeld = new Promise<void>((r) => (releaseCount = r));
	let releaseCounted!: () => void;
	const countedHeld = new Promise<void>((r) => (releaseCounted = r));
	server.use(
		...homeHandlers({ history: [{ ep_no: '10', id: `row-${kitsuId}`, title: SHOW }] }, [
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(kitsuId, SHOW, 12)])
			),
			http.post(`${API_BASE}/api/availability`, async () => {
				await countHeld;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 10 })
				);
			}),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				for (const ask of body.asks) caps.push(ask.cap);
				if (body.asks.some((ask) => ask.cap === 10)) await countedHeld;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		])
	);
	return { caps, releaseCount, releaseCounted };
}

/** Home with one history row, watched to 10, of a show Kitsu and the
 *  source count 10 episodes of. The question with the source's count is
 *  answered saying, with the switch on, to ask it again a second later,
 *  and fails once `failing` is set. */
function serveLapsing(kitsuId: string, on: boolean) {
	const counted = { asked: 0, failing: false };
	server.use(
		...homeHandlers({ history: [{ ep_no: '10', id: `row-${kitsuId}`, title: SHOW }] }, [
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(kitsuId, SHOW, 10)])
			),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 10 })
				)
			),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				const steps = fakeSteps(body.asks);
				if (!body.asks.some((ask) => ask.cap === 10))
					return HttpResponse.json<{ steps: Steps[] }>({ steps });
				counted.asked += 1;
				if (counted.failing) return errorAnswer(500);
				return HttpResponse.json<{ steps: Steps[] }>({
					steps: on ? steps.map((x) => ({ ...x, recheck_in: 1 })) : steps
				});
			})
		])
	);
	return counted;
}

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
	describe(`a Continue card whose count moves, with the switch ${on ? 'on' : 'off'}`, () => {
		it('names no episode from the answer to the count before', async () => {
			switchState(on, 'card-count');
			const row = serveRow(on ? '9101' : '9102');
			app = mount(HomePage, { target });
			// Matched, with Kitsu's count: the card goes on to 11.
			await until(() => names(11), 'the card to name episode 11');

			row.releaseCount();
			await until(() => row.caps.includes(10), "the question with the source's count");
			// That question is out: the card names nothing from the one
			// before.
			for (const wait of [20, 100]) {
				await pause(wait);
				expect(names(11), `after ${wait} ms`).toBe(false);
				// Its episode line waits, and the card says it is busy.
				expect(cardButton()?.getAttribute('aria-busy'), `after ${wait} ms`).toBe('true');
			}
			row.releaseCounted();
			await until(() => names(10), 'the card to name episode 10');
			expect(names(11)).toBe(false);
			expect(cardButton()?.getAttribute('aria-busy')).toBe('false');
		});

		it('names no episode once its answer lapsed and the question asked again failed', async () => {
			switchState(on, 'card-lapse');
			const counted = serveLapsing(on ? '9103' : '9104', on);
			app = mount(HomePage, { target });
			await until(() => names(10), 'the card to name episode 10');
			const before = counted.asked;
			counted.failing = true;
			if (!on) {
				// Nothing lapses: the card goes on naming its episode, and
				// nothing is asked again.
				await pause(1500);
				expect(names(10)).toBe(true);
				expect(counted.asked).toBe(before);
				return;
			}
			// Past the second the answer holds for, the question is asked
			// again and fails, past its waits: the card no longer names the
			// lapsed answer's episode, and says it could not check.
			await until(
				() => card()?.textContent?.includes(m.detail_play_unchecked()) ?? false,
				'the card to say it could not check',
				5000
			);
			expect(counted.asked).toBeGreaterThan(before);
			expect(names(10)).toBe(false);
		});
	});
}
