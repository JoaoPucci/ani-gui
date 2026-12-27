// Acceptance: a Continue card names only the answer to the question it
// asks now.
//
// Where a Continue card goes is the backend's answer to the steps route
// (`POST /api/availability/steps`), asked with the count the card draws
// with: the show's count as Kitsu gives it once the card is matched,
// then the source's once the card's check answers. The two can lead to
// different episodes: a show Kitsu counts 12 episodes of and the source
// 10, watched to 10, goes on to 11 by Kitsu's count and replays 10 by
// the source's. So a card waits for its check, as the show page's Play
// does: it asks nothing before then, reads as it does before its answer
// — a placeholder line, no episode, busy — and names 10 once the answer
// to the question asked with the source's count lands. A check that
// finds no count leaves the show's count to ask with. A check that
// fails, or one out past its bound, leaves the card unable to know
// where it goes: it is drawn with its show's art and "Next episode",
// no number, and stays so. The card's click and its pill act on that
// answer too.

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
	return {
		...real,
		askSteps: real.askedAgain(real.bounded(availabilitySteps), [5, 5, 5])
	};
});
// A card's check is given up a second after it begins to wait.
vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 1000 }));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type { AvailabilityResponse, KitsuAnimeRef } from '../../src/lib/api';
import { goto } from '$app/navigation';
import { availabilityAnswer, errorAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const SHOW = 'Counted Card';

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	vi.mocked(goto).mockClear();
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The card's cell, whatever it draws. */
const card = () => target.querySelector<HTMLElement>('.resume-cell');
/** The card's button: a matched card is one. */
const cardButton = () => target.querySelector<HTMLButtonElement>('.resume-cell button.resume-card');
/** The card's pill: the card is a guess. */
const pill = () => target.querySelector<HTMLButtonElement>('.resume-cell .resume-link');
/** The episodes the card's clicks asked to play. */
const plays = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url, 'http://x').searchParams)
		.filter((p) => p.get('prefetch') === null)
		.map((p) => p.get('episode'));
/** Whether the card names `episode`. */
const names = (episode: number) =>
	card()?.textContent?.includes(m.home_resume_episode_label({ episode })) ?? false;
/** Whether the card is drawn without a number: "Next episode", no
 *  episode named, and not busy. */
const unsure = () =>
	(card()?.textContent?.includes(m.home_resume_next_episode()) ?? false) &&
	!names(10) &&
	!names(11) &&
	cardButton()?.getAttribute('aria-busy') !== 'true';

/** Home with one history row, watched to 10, of a show Kitsu counts 12
 *  episodes of and the source 10 (`probed`; null: the check finds no
 *  count; `fails`: it fails). The card's check, the click's own included,
 *  is held until `releaseCount`, and the answer to a question asked with
 *  the source's count until `releaseCounted`. */
function serveRow(
	kitsuId: string,
	probed: number | null | 'fails' = 10,
	/** Whether the card's own check is held for good, the click's lookup
	 *  answering at once. */
	backgroundHeld = false
) {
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
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const { background } = (await request.json()) as { background?: boolean };
				if (backgroundHeld && background !== false) await new Promise<never>(() => {});
				await countHeld;
				if (probed === 'fails') return errorAnswer(500);
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: probed })
				);
			}),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				for (const ask of body.asks) caps.push(ask.cap);
				if (body.asks.some((ask) => ask.cap === 10)) await countedHeld;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			}),
			// The card's line, which its pill's picker opens for.
			http.post(`${API_BASE}/api/history/link-group`, async ({ request }) => {
				const body = (await request.json()) as { card: string };
				return HttpResponse.json<string[]>([body.card]);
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
	const counted: { asked: number; failing: boolean; held: Promise<void> | null } = {
		asked: 0,
		failing: false,
		held: null
	};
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
				if (counted.held) await counted.held;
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
		it('names no episode and asks nothing before its check lands, then names the answer to the count it found', async () => {
			switchState(on, 'card-count');
			const row = serveRow(on ? '9101' : '9102');
			app = mount(HomePage, { target });
			// Matched: the card stands, with no episode, busy, and asks
			// nothing while its check is out.
			await until(() => cardButton() !== null, 'the matched card');
			for (const wait of [20, 200]) {
				await pause(wait);
				expect(names(11), `after ${wait} ms`).toBe(false);
				expect(names(10), `after ${wait} ms`).toBe(false);
				expect(cardButton()?.getAttribute('aria-busy'), `after ${wait} ms`).toBe('true');
			}
			expect(row.caps).toEqual([]);

			row.releaseCount();
			await until(() => row.caps.includes(10), "the question with the source's count");
			// That question is out: the card still names nothing.
			for (const wait of [20, 100]) {
				await pause(wait);
				expect(names(11), `after ${wait} ms`).toBe(false);
				expect(cardButton()?.getAttribute('aria-busy'), `after ${wait} ms`).toBe('true');
			}
			row.releaseCounted();
			await until(() => names(10), 'the card to name episode 10');
			expect(names(11)).toBe(false);
			expect(cardButton()?.getAttribute('aria-busy')).toBe('false');
			// Never asked with the show's count.
			expect(row.caps).not.toContain(12);
		});

		it("asks with the show's count once a check that found no count lands", async () => {
			switchState(on, 'card-null');
			const row = serveRow(on ? '9111null' : '9112null', null);
			app = mount(HomePage, { target });
			await until(() => cardButton() !== null, 'the matched card');
			await pause(100);
			expect(row.caps).toEqual([]);
			expect(names(11)).toBe(false);
			row.releaseCount();
			await until(() => names(11), 'the card to name episode 11');
			expect(row.caps.length).toBeGreaterThan(0);
			expect(row.caps.every((cap) => cap === 12)).toBe(true);
		});

		it('is drawn without a number once a check that failed lands, asking nothing', async () => {
			switchState(on, 'card-fails');
			const row = serveRow(on ? '9111fails' : '9112fails', 'fails');
			app = mount(HomePage, { target });
			await until(() => cardButton() !== null, 'the matched card');
			await pause(100);
			expect(row.caps).toEqual([]);
			row.releaseCount();
			await until(unsure, 'the card drawn without a number');
			await pause(100);
			expect(row.caps).toEqual([]);
			expect(names(11)).toBe(false);
		});

		it('names the answer to the count its click read, while its own check never lands', async () => {
			switchState(on, 'card-click-check');
			const row = serveRow(on ? '9151' : '9152', 10, true);
			row.releaseCount();
			row.releaseCounted();
			app = mount(HomePage, { target });
			await until(() => cardButton() !== null, 'the matched card');
			await pause(100);
			expect(names(10) || names(11)).toBe(false);
			cardButton()!.click();
			await until(() => plays().length > 0, 'the play');
			expect(plays()).toEqual(['10']);
			// The click's lookup is the card's check: the card names 10.
			await until(() => names(10), 'the card to name episode 10');
			expect(names(11)).toBe(false);
		});

		it('a click before the check lands plays the answer to the count it found', async () => {
			switchState(on, 'card-click');
			const row = serveRow(on ? '9121' : '9122');
			app = mount(HomePage, { target });
			await until(() => cardButton() !== null, 'the matched card');
			cardButton()!.click();
			await pause(100);
			expect(plays()).toEqual([]);
			row.releaseCount();
			await until(() => row.caps.includes(10), "the question with the source's count");
			row.releaseCounted();
			await until(() => plays().length > 0, 'the play');
			expect(plays()).toEqual(['10']);
			expect(row.caps).not.toContain(12);
		});

		it("a pill pressed before the check lands opens the picker at the checked answer's episode", async () => {
			switchState(on, 'card-pill');
			const row = serveRow(on ? '9131' : '9132');
			app = mount(HomePage, { target });
			await until(() => pill() !== null, "the card's pill");
			pill()!.click();
			await pause(100);
			// Waiting on the check: busy, nothing opened, nothing asked.
			expect(target.querySelector('dialog')?.open ?? false).toBe(false);
			expect(pill()?.getAttribute('aria-busy')).toBe('true');
			expect(row.caps).toEqual([]);
			row.releaseCount();
			await until(() => row.caps.includes(10), "the question with the source's count");
			// The card asked only with the count its check found. (The
			// picker asks its own question as it opens, which the episode
			// Home names overrides.)
			expect(row.caps).not.toContain(12);
			row.releaseCounted();
			await until(() => target.querySelector('dialog')?.open === true, 'the picker');
			const text = target.querySelector('dialog')!.textContent ?? '';
			expect(text).toContain(m.detail_link_dialog_body({ episode: '10', title: SHOW }));
			expect(text).not.toContain(m.detail_link_dialog_body({ episode: '11', title: SHOW }));
		});

		it('a pill pressed before the check lands opens nothing once its card was removed meanwhile', async () => {
			switchState(on, 'card-pill-removed');
			const row = serveRow(on ? '9141' : '9142');
			server.use(
				http.delete(`${API_BASE}/api/history/:id`, () => new HttpResponse(null, { status: 204 }))
			);
			const toasts = vi.spyOn(toastStore, 'push');
			app = mount(HomePage, { target });
			await until(() => pill() !== null, "the card's pill");
			pill()!.click();
			await pause(50);
			// The card is removed while its pill waits on the check.
			target.querySelector<HTMLButtonElement>('.resume-cell .resume-delete')!.click();
			const confirm = () =>
				Array.from(document.querySelectorAll('button')).find(
					(b) => b.textContent?.trim() === m.home_delete_confirm_button()
				) ?? null;
			await until(() => confirm() !== null, 'the confirm dialog');
			confirm()!.click();
			await until(() => cardButton() === null, 'the card to leave');
			row.releaseCount();
			row.releaseCounted();
			await pause(200);
			expect(target.querySelector('dialog')?.open ?? false).toBe(false);
			expect(toasts).not.toHaveBeenCalled();
			toasts.mockRestore();
		});

		it('a pill pressed before the check lands opens nothing once Clear history landed meanwhile', async () => {
			switchState(on, 'card-pill-cleared');
			const row = serveRow(on ? '9143' : '9144');
			server.use(
				http.delete(`${API_BASE}/api/history`, () => new HttpResponse(null, { status: 204 }))
			);
			const toasts = vi.spyOn(toastStore, 'push');
			app = mount(HomePage, { target });
			await until(() => pill() !== null, "the card's pill");
			pill()!.click();
			await pause(50);
			// History is cleared while the pill waits on the check.
			Array.from(target.querySelectorAll<HTMLButtonElement>('.strip-header button'))
				.find((b) => b.textContent?.trim() === m.home_clear_history_action())!
				.click();
			const confirm = () =>
				Array.from(document.querySelectorAll('button')).find(
					(b) => b.textContent?.trim() === m.home_clear_confirm_button()
				) ?? null;
			await until(() => confirm() !== null, 'the confirm dialog');
			confirm()!.click();
			await until(() => cardButton() === null, 'the card to leave');
			row.releaseCount();
			row.releaseCounted();
			await pause(200);
			expect(target.querySelector('dialog')?.open ?? false).toBe(false);
			expect(toasts).not.toHaveBeenCalled();
			toasts.mockRestore();
		});

		it('names no episode, its artwork kept, while its lapsed answer is asked again', async () => {
			switchState(on, 'card-lapse-asked');
			const counted = serveLapsing(on ? '9105' : '9106', on);
			app = mount(HomePage, { target });
			await until(() => names(10), 'the card to name episode 10');
			const lookNow = () => card()!.querySelector('.resume-poster')?.getAttribute('data-look');
			const drawnLook = lookNow();
			// The show the card names, drawn this visit, never a skeleton.
			const showNow = () =>
				card()!.querySelector('.resume-show:not(.resume-line-skeleton)')?.textContent ?? null;
			const shownShow = showNow();
			expect(shownShow).toBeTruthy();
			const before = counted.asked;
			let release!: () => void;
			counted.held = new Promise<void>((r) => (release = r));
			if (!on) {
				// Nothing lapses: the card goes on naming its episode.
				await pause(1500);
				expect(names(10)).toBe(true);
				expect(showNow()).toBe(shownShow);
				expect(counted.asked).toBe(before);
				release();
				return;
			}
			// Past the second the answer holds for, it is asked again, held.
			await until(
				() => counted.asked > before && !names(10),
				'the question asked again, naming no episode',
				3000
			);
			expect(cardButton()!.getAttribute('aria-busy')).toBe('true');
			expect(lookNow()).toBe(drawnLook);
			expect(showNow()).toBe(shownShow);
			counted.held = null;
			release();
			await until(() => names(10), 'the card to name the answer again');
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

		it('is drawn without a number once its check is out past its bound, and stays so when the check lands', async () => {
			switchState(on, 'card-check-bound');
			const row = serveRow(on ? '9161' : '9162');
			app = mount(HomePage, { target });
			await until(() => cardButton() !== null, 'the matched card');
			await pause(300);
			expect(unsure()).toBe(false);
			await until(unsure, 'the card drawn without a number', 3000);
			// It is drawn from what it knows, the show's poster, never a
			// skeleton.
			const lookNow = () => card()!.querySelector('.resume-poster')?.getAttribute('data-look');
			expect(card()!.querySelector('.resume-line-skeleton')).toBeNull();
			expect(lookNow()).not.toBe('pending');
			expect(card()!.textContent).not.toContain(m.detail_play_unchecked());
			// Its check lands: the card asks nothing, and stays as it is.
			row.releaseCount();
			row.releaseCounted();
			await pause(300);
			expect(unsure()).toBe(true);
			expect(row.caps).toEqual([]);
		});

		it('plays the count its click reads, once its check is out past its bound', async () => {
			switchState(on, 'card-check-bound-click');
			const row = serveRow(on ? '9163' : '9164', 10, true);
			row.releaseCount();
			row.releaseCounted();
			app = mount(HomePage, { target });
			await until(unsure, 'the card drawn without a number', 3000);
			cardButton()!.click();
			await until(() => plays().length > 0, 'the play');
			expect(plays()).toEqual(['10']);
		});

		it('opens its picker naming no episode, once its check is out past its bound', async () => {
			switchState(on, 'card-check-bound-pill');
			serveRow(on ? '9165' : '9166', 10, true);
			app = mount(HomePage, { target });
			await until(() => pill() !== null, "the card's pill");
			pill()!.click();
			await until(() => document.querySelector('dialog')?.open === true, 'the picker', 3000);
			const text = document.querySelector('dialog')!.textContent ?? '';
			expect(text).toContain(m.detail_link_dialog_body_no_episode({ title: SHOW }));
			for (const episode of ['10', '11', '12'])
				expect(text).not.toContain(m.detail_link_dialog_body({ episode, title: SHOW }));
		});
	});
}
