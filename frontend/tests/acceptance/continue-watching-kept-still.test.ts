// Acceptance: a Continue card keeps the episode's still it drew through
// a question that fails, and names no episode over it.
//
// A card whose check answered a count that is not final names an
// episode over that episode's still; the count is read again and moves
// (a refused probe answers the search hit's count, one high, and the
// re-probe confirms the true one), so the card asks where it goes again.
// When that question fails, the card says it could not check. It used
// to drop the still it drew: still, skeleton, still. It keeps the still,
// names no episode over it, and once the question is answered names
// the new episode only once it no longer draws the old one's still,
// then lands on that episode's still, its own question asked again. A
// remembered card answered again with the look it shows stays drawn at
// once, never fading in as a new look.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type { AvailabilityResponse, KitsuAnimeRef, KitsuEpisode } from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer } from '../answers';

const SHOW = 'Cowboy Bebop';
const WATCHED = 12;
/** What the refused probe reports: one high. */
const REFUSED_CAP = 13;
/** What the re-probe confirms. */
const TRUE_CAP = 12;
/** Comfortably past the breaker cooldown the re-probe waits out. */
const PAST_COOLDOWN_MS = 90_000;

const thumb = (n: number) => `https://media.kitsu.app/episodes/${n}/kept.jpg`;

function episode(n: number): KitsuEpisode {
	return {
		id: `ep-${n}`,
		canonical_title: `Episode title ${n}`,
		season_number: 1,
		number: n,
		relative_number: n,
		length: 24,
		synopsis: null,
		airdate: null,
		thumbnail: { original: thumb(n) }
	};
}

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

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

beforeEach(() => {
	vi.useFakeTimers();
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	vi.useRealTimers();
});

/** Poll under fake timers, stepping the clock 10 ms at a time. */
async function until(predicate: () => boolean, what: string, steps = 4000) {
	for (let i = 0; i < steps; i++) {
		if (predicate()) return;
		await vi.advanceTimersByTimeAsync(10);
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const card = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		b.textContent?.includes(SHOW)
	) ?? null;
const poster = () => card()?.querySelector('.resume-poster') ?? null;
const still = () => {
	const src = poster()?.querySelector('img')?.getAttribute('src');
	return src ? new URL(src).searchParams.get('url') : null;
};
const named = () => card()?.querySelector('.resume-ep-num')?.textContent?.trim() || null;
const saysUnchecked = () => (card()?.textContent ?? '').includes(m.detail_play_unchecked());

for (const on of [false, true]) {
	describe(`the Continue cards whose own questions fail, with the switch ${on ? 'on' : 'off'}`, () => {
		it('are asked again together, in one request on each pause', async () => {
			switchState(on, 'batched-retry');
			const shows = ['Show Alpha', 'Show Beta'];
			// Each request's number of asks, once the cards gave up.
			let window: number[] | null = null;
			let failing = true;
			server.use(
				...homeHandlers(
					{
						history: shows.map((title, i) => ({ ep_no: '3', id: `allanime-${i}`, title }))
					},
					[
						http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
							const { query } = (await request.json()) as { query: string };
							const i = shows.findIndex((t) => query.startsWith(t));
							return HttpResponse.json<KitsuAnimeRef[]>(
								i < 0 ? [] : [kitsuRef(String(i + 1), shows[i], 26)]
							);
						}),
						http.post(`${API_BASE}/api/availability`, () =>
							HttpResponse.json<AvailabilityResponse>(
								availabilityAnswer({
									available: true,
									episode_count: 26,
									episode_count_approximate: false
								})
							)
						),
						// Each show's episode 4, by a title of its own.
						http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ params }) =>
							HttpResponse.json<KitsuEpisode[]>([
								{ ...episode(4), canonical_title: `${shows[Number(params.id) - 1]} four` }
							])
						),
						http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
							const body = (await request.json()) as StepsAsks;
							window?.push(body.asks.length);
							if (failing) return errorAnswer(500);
							return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
						})
					]
				)
			);
			app = mount(HomePage, { target });
			const unchecked = (show: string) =>
				Array.from(target.querySelectorAll('button.resume-card')).some(
					(b) =>
						(b.textContent ?? '').includes(show) &&
						(b.textContent ?? '').includes(m.detail_play_unchecked())
				);
			await until(() => shows.every(unchecked), 'both cards to say they could not check');
			// Past the short waits of the questions already out.
			await vi.advanceTimersByTimeAsync(4_000);
			window = [];
			await vi.advanceTimersByTimeAsync(150_000);
			// Asked again, the cards' questions go out together: Home's
			// one question for all of them, and the two cards' own.
			expect(window.length).toBeGreaterThan(0);
			expect(window.filter((n) => n !== 2)).toEqual([]);
			// The cards' own questions were among them: once the backend
			// answers, each card reads its episode's title.
			failing = false;
			await until(
				() =>
					shows.every((show) =>
						Array.from(target.querySelectorAll('button.resume-card')).some((b) =>
							(b.textContent ?? '').includes(`${show} four`)
						)
					),
				"each card's episode 4 by its title",
				10_000
			);
		});
	});

	describe(`a Continue card whose question fails once it drew an episode, with the switch ${on ? 'on' : 'off'}`, () => {
		it("keeps the episode's still, names no episode over it, then names the answer's episode, never over the old one's still, and lands on its own", async () => {
			switchState(on, 'kept-still');
			const steps = { failing: false };
			let probes = 0;
			server.use(
				...homeHandlers({ history: [{ ep_no: String(WATCHED), id: 'allanime-1', title: SHOW }] }, [
					http.post(`${API_BASE}/api/kitsu/search`, () =>
						HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
					),
					http.post(`${API_BASE}/api/availability`, () => {
						probes += 1;
						return HttpResponse.json<AvailabilityResponse>(
							probes === 1
								? availabilityAnswer({
										available: true,
										episode_count: REFUSED_CAP,
										episode_count_approximate: true
									})
								: availabilityAnswer({
										available: true,
										episode_count: TRUE_CAP,
										episode_count_approximate: false
									})
						);
					}),
					http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
						HttpResponse.json<KitsuEpisode[]>([episode(TRUE_CAP), episode(REFUSED_CAP)])
					),
					http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
						const body = (await request.json()) as StepsAsks;
						if (steps.failing) return errorAnswer(500);
						return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
					})
				])
			);
			app = mount(HomePage, { target });
			await until(
				() => still() === thumb(REFUSED_CAP) && named() === String(REFUSED_CAP),
				`episode ${REFUSED_CAP}'s still, named`
			);
			// From here: never a skeleton, never an episode named over
			// another episode's still.
			const seen: { look: string | null; still: string | null; named: string | null }[] = [];
			const record = () =>
				seen.push({
					look: poster()?.getAttribute('data-look') ?? null,
					still: still(),
					named: named()
				});
			const observer = new MutationObserver(record);
			observer.observe(target, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
			// The re-probe confirms the true count, and the question it
			// asks fails, past its short waits.
			steps.failing = true;
			await vi.advanceTimersByTimeAsync(PAST_COOLDOWN_MS);
			await until(() => probes > 1 && saysUnchecked(), 'the card to say it could not check');
			expect(still()).toBe(thumb(REFUSED_CAP));
			expect(named()).toBeNull();
			// Asked again by itself once the backend answers: the card
			// names episode 12, never over episode 13's still.
			steps.failing = false;
			await until(() => named() === String(TRUE_CAP), `episode ${TRUE_CAP}, named`);
			observer.disconnect();
			record();
			expect(seen.map((s) => s.look)).not.toContain('pending');
			for (const s of seen) {
				if (s.named === null || s.still === null) continue;
				expect(s.still, `episode ${s.named} named over another's still`).toBe(
					thumb(Number(s.named))
				);
			}
			// Its own question, asked while the backend could not answer,
			// is asked again too: the card lands on episode 12's still.
			await until(() => still() === thumb(TRUE_CAP), `episode ${TRUE_CAP}'s still`);
			expect(named()).toBe(String(TRUE_CAP));
		});

		it('asks nothing more for a card whose question failed once the history is cleared', async () => {
			switchState(on, 'kept-cleared');
			let asked = 0;
			server.use(
				...homeHandlers({ history: [{ ep_no: '3', id: 'allanime-3', title: SHOW }] }, [
					http.post(`${API_BASE}/api/kitsu/search`, () =>
						HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
					),
					http.post(`${API_BASE}/api/availability`, () =>
						HttpResponse.json<AvailabilityResponse>(
							availabilityAnswer({
								available: true,
								episode_count: 26,
								episode_count_approximate: false
							})
						)
					),
					http.post(`${API_BASE}/api/availability/steps`, () => {
						asked += 1;
						return errorAnswer(500);
					}),
					http.delete(`${API_BASE}/api/history`, () => new HttpResponse(null, { status: 204 }))
				])
			);
			app = mount(HomePage, { target });
			await until(() => saysUnchecked(), 'the card to say it could not check');
			Array.from(target.querySelectorAll<HTMLButtonElement>('.strip-header button'))
				.find((b) => b.textContent?.trim() === m.home_clear_history_action())!
				.click();
			const confirm = () =>
				Array.from(document.querySelectorAll('button')).find(
					(b) => b.textContent?.trim() === m.home_clear_confirm_button()
				) ?? null;
			await until(() => confirm() !== null, 'the confirm dialog');
			confirm()!.click();
			await until(() => card() === null, 'the card to leave');
			// Past any ask already out and its short waits.
			await vi.advanceTimersByTimeAsync(4_000);
			const before = asked;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(before);
		});

		it('asks nothing more for a card whose question failed once it is removed', async () => {
			switchState(on, 'kept-removed');
			let asked = 0;
			server.use(
				...homeHandlers({ history: [{ ep_no: '3', id: 'allanime-3', title: SHOW }] }, [
					http.post(`${API_BASE}/api/kitsu/search`, () =>
						HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
					),
					http.post(`${API_BASE}/api/availability`, () =>
						HttpResponse.json<AvailabilityResponse>(
							availabilityAnswer({
								available: true,
								episode_count: 26,
								episode_count_approximate: false
							})
						)
					),
					http.post(`${API_BASE}/api/availability/steps`, () => {
						asked += 1;
						return errorAnswer(500);
					}),
					http.delete(`${API_BASE}/api/history/:id`, () => new HttpResponse(null, { status: 204 }))
				])
			);
			app = mount(HomePage, { target });
			await until(() => saysUnchecked(), 'the card to say it could not check');
			target.querySelector<HTMLButtonElement>('.resume-cell .resume-delete')!.click();
			const confirm = () =>
				Array.from(document.querySelectorAll('button')).find(
					(b) => b.textContent?.trim() === m.home_delete_confirm_button()
				) ?? null;
			await until(() => confirm() !== null, 'the confirm dialog');
			confirm()!.click();
			await until(() => card() === null, 'the card to leave');
			// Past any ask already out and its short waits.
			await vi.advanceTimersByTimeAsync(4_000);
			const before = asked;
			await vi.advanceTimersByTimeAsync(300_000);
			expect(asked).toBe(before);
		});

		it('keeps drawing a remembered card at once when its failed question is answered with the look it shows', async () => {
			// A first visit settles the card at episode 4, over its still.
			// Home is opened again: the card is drawn at once, its question
			// fails, then is answered with episode 4 again. It never fades
			// in as a new look.
			switchState(on, 'kept-instant');
			const steps = { failing: false };
			server.use(
				...homeHandlers({ history: [{ ep_no: '3', id: 'allanime-2', title: SHOW }] }, [
					http.post(`${API_BASE}/api/kitsu/search`, () =>
						HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
					),
					http.post(`${API_BASE}/api/availability`, () =>
						HttpResponse.json<AvailabilityResponse>(
							availabilityAnswer({
								available: true,
								episode_count: 26,
								episode_count_approximate: false
							})
						)
					),
					http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
						HttpResponse.json<KitsuEpisode[]>([episode(4)])
					),
					http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
						const body = (await request.json()) as StepsAsks;
						if (steps.failing) return errorAnswer(500);
						return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
					})
				])
			);
			app = mount(HomePage, { target });
			await until(() => still() === thumb(4) && named() === '4', "episode 4's still, named");
			unmount(app);
			app = null;
			// What the sources keep changed meanwhile: the answer kept from
			// the first visit is not taken again, and the card asks.
			factsSeen(`kept-instant-${on}-again`);
			steps.failing = true;
			const body = () => card()?.querySelector('.resume-body') ?? null;
			const seen: { landed: boolean; instant: boolean }[] = [];
			const record = () => {
				if (!card()) return;
				seen.push({
					landed: body()?.classList.contains('look-landed') ?? false,
					instant: poster()?.classList.contains('look-instant') ?? false
				});
			};
			const observer = new MutationObserver(record);
			observer.observe(target, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
			app = mount(HomePage, { target });
			await until(() => saysUnchecked(), 'the card to say it could not check');
			expect(still()).toBe(thumb(4));
			steps.failing = false;
			await until(() => named() === '4' && !saysUnchecked(), 'episode 4, named again');
			// Its own question is answered too, and its details read: the
			// look it shows, decided again.
			await vi.advanceTimersByTimeAsync(20_000);
			observer.disconnect();
			record();
			expect(still()).toBe(thumb(4));
			expect(seen.length).toBeGreaterThan(0);
			expect(seen.some((s) => s.landed)).toBe(false);
			expect(seen.every((s) => s.instant)).toBe(true);
		});
	});
}
