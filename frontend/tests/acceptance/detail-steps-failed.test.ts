// Acceptance: the show page when the backend cannot say where Play goes.
//
// Play, Download and the Play button's words ask the backend's steps
// route (`POST /api/availability/steps`) where the viewer goes. The
// route answers on this machine, so it fails only while the backend is
// out of reach; the page asks again after short waits, and past them
// the page must still never claim what it does not know, nor leave a
// click that does nothing. For a show with history:
//
// - while the answer is out, Play reads a plain "Play", busy, never
//   "Play episode 1";
// - once it failed, Play says it could not check, and a click asks
//   again and says so again if that fails too; once the backend
//   answers, the click plays the episode it names;
// - Download opens its dialog anyway: on the show page the episode only
//   seeds the dialog, which opens on the whole listed range.
//
// A backend that takes the question and never answers is given up once
// each ask has waited its bound, and the page then reads as above.
//
// The steps reader is the app's own, asked again after waits shortened
// for the test (the same three waits, a few milliseconds each), each ask
// bounded by a wait a case may shorten too.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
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

import { goto } from '$app/navigation';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '71';
const TITLE = 'Unchecked Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	stepsBound.ms = 60_000;
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
	vi.mocked(goto).mockClear();
	forgetNavigationListeners();
	for (const t of [...toastStore.items]) toastStore.dismiss(t.id);
	setParams({ id: KITSU_ID });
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

function kitsuEpisodes(count: number): KitsuEpisode[] {
	return Array.from({ length: count }, (_, i) => ({
		id: `ep-${i + 1}`,
		number: i + 1,
		relative_number: i + 1,
		canonical_title: `Episode ${i + 1}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));
}

/** The show page's backend for a show of `count` episodes, its history
 *  row at `watched` — none when 0 — its steps route failing until the
 *  case says otherwise, holding its answer until released while
 *  `holding` says so, and never answering while `hanging` does.
 *  `historyHeld` holds the row's read until `releaseHistory`. Records
 *  the plays the page starts. The count is the case's own, so no answer
 *  kept from another case answers its page at once. */
function serve(count: number, watched: number, { historyHeld = false } = {}) {
	const plays: string[] = [];
	const state = { failing: true, holding: false, hanging: false, asked: 0 };
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	let releaseHistory!: () => void;
	const historyRead = new Promise<void>((r) => (releaseHistory = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, count), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(count))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, async () => {
			if (historyHeld) await historyRead;
			return HttpResponse.json<HistoryRowByKitsu | null>(
				watched === 0 ? null : { id: `row-${count}`, ep_no: String(watched), title: TITLE }
			);
		}),
		http.get(`${API_BASE}/api/history/row-${count}/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: String(watched) })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, () =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: count,
					extra_episodes: [],
					episode_count_approximate: false
				})
			)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			state.asked += 1;
			if (state.hanging) await new Promise<never>(() => {});
			if (state.holding) await held;
			if (state.failing) return errorAnswer(500);
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play`, async ({ request }) => {
			const body = (await request.json()) as { episode?: string; prefetch?: boolean };
			if (!body.prefetch) plays.push(body.episode ?? '');
			return HttpResponse.json<CreateSessionResponse>(
				sessionAnswer({
					session_id: `session-${body.episode}`,
					media_url: `${API_BASE}/s/session-${body.episode}/master.m3u8`,
					media_kind: 'hls'
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { plays, state, release, releaseHistory };
}

const buttonWith = (words: string) =>
	Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').includes(words)
	) ?? null;
/** The Play button: the one that plays, whatever it reads. */
const playButton = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
const unchecked = () => (playButton()?.textContent ?? '').includes(m.detail_play_unchecked());
const said = () => toastStore.items.map((t) => t.message);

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
	describe(`the show page, when where Play goes cannot be asked, with the switch ${on ? 'on' : 'off'}`, () => {
		it('reads a plain Play, never episode 1, and says it could not check', async () => {
			switchState(on, 'label');
			serve(31, 5);
			app = mount(DetailPage, { target });
			await until(() => playButton() !== null, 'the Play button');
			expect(playButton()!.textContent).toContain(m.detail_play_button_play());
			expect(playButton()!.textContent).not.toContain(m.detail_play_button_episode_one());
			await until(unchecked, 'Play to say it could not check');
			expect(playButton()!.textContent).not.toContain(m.detail_play_button_episode_one());
			expect(playButton()!.textContent).not.toContain(m.detail_play_button_continue());
		});

		it('says so on a click that fails again, and plays once the backend answers', async () => {
			switchState(on, 'click');
			const show = serve(32, 5);
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			playButton()!.click();
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the click to say so');
			expect(show.plays).toEqual([]);
			show.state.failing = false;
			playButton()!.click();
			await until(() => show.plays.length > 0, 'the play');
			expect(show.plays).toEqual(['6']);
		});

		it('reads a plain Play, busy, while the history row is read, never episode 1', async () => {
			switchState(on, 'history-held');
			const show = serve(36, 5, { historyHeld: true });
			show.state.failing = false;
			app = mount(DetailPage, { target });
			await until(() => playButton() !== null, 'the Play button');
			expect(playButton()!.textContent).toContain(m.detail_play_button_play());
			expect(playButton()!.textContent).not.toContain(m.detail_play_button_episode_one());
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			show.releaseHistory();
			await until(
				() => buttonWith(m.detail_play_button_resume({ episode: '6' })) !== null,
				'Play to name episode 6'
			);
		});

		it('says it could not check beside Play episode 1, for a show never started', async () => {
			switchState(on, 'never-started');
			const show = serve(37, 0);
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			expect(playButton()!.textContent).toContain(m.detail_play_button_episode_one());
			playButton()!.click();
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the click to say so');
			show.state.failing = false;
			playButton()!.click();
			await until(() => show.plays.length > 0, 'the play');
			expect(show.plays).toEqual(['1']);
		});

		it('shows Play busy while a click waits for its answer', async () => {
			switchState(on, 'click-busy');
			const show = serve(38, 5);
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			show.state.holding = true;
			show.state.failing = false;
			playButton()!.click();
			await tick();
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			show.release();
			await until(() => show.plays.length > 0, 'the play');
			expect(show.plays).toEqual(['6']);
		});

		it('shows Download busy while its click waits for where Play goes', async () => {
			switchState(on, 'download-busy');
			const show = serve(39, 5);
			show.state.holding = true;
			show.state.failing = false;
			app = mount(DetailPage, { target });
			await until(
				() => buttonWith(m.detail_download_button())?.disabled === false && show.state.asked > 0,
				'Download offered'
			);
			buttonWith(m.detail_download_button())!.click();
			await tick();
			expect(buttonWith(m.detail_download_button())!.getAttribute('aria-busy')).toBe('true');
			show.release();
			await until(() => target.querySelector('[role="dialog"]') !== null, 'the download dialog');
			expect(buttonWith(m.detail_download_button())!.getAttribute('aria-busy')).not.toBe('true');
		});

		// The dialog shows no episode of Play's on the show page: it opens on
		// All, and Range asks for its own opening range and says "Checking…"
		// while that is out. So a Download click never waits for Play's
		// answer.
		for (const how of ['pending', 'hanging'] as const) {
			it(`opens Download at once, in Range checking, while where Play goes is ${how}`, async () => {
				switchState(on, `download-${how}`);
				const show = serve(how === 'pending' ? 47 : 46, 5);
				show.state.failing = false;
				if (how === 'pending') show.state.holding = true;
				else show.state.hanging = true;
				app = mount(DetailPage, { target });
				await until(
					() => buttonWith(m.detail_download_button())?.disabled === false && show.state.asked > 0,
					'Download offered'
				);
				buttonWith(m.detail_download_button())!.click();
				await tick();
				const dialog = target.querySelector('[role="dialog"]');
				expect(dialog).not.toBeNull();
				expect(buttonWith(m.detail_download_button())!.getAttribute('aria-busy')).not.toBe('true');
				Array.from(dialog!.querySelectorAll('button'))
					.find((b) => (b.textContent ?? '').includes(m.download_mode_range()))!
					.click();
				await tick();
				// Range's own question is out, as Play's is: it names nothing
				// and Start download waits.
				expect(dialog!.textContent).toContain(m.download_range_checking());
				const confirm = Array.from(dialog!.querySelectorAll('button')).find((b) =>
					(b.textContent ?? '').includes(m.download_button_confirm())
				)!;
				expect(confirm.disabled).toBe(true);
				expect(confirm.getAttribute('aria-busy')).toBe('true');
				if (how === 'hanging') return;
				show.release();
				const to = () =>
					dialog!.querySelector<HTMLInputElement>(
						`input[aria-label="${m.download_range_to_aria_label()}"]`
					)!;
				await until(() => to().value === '47', 'the opening range');
				expect(confirm.disabled).toBe(false);
			});
		}

		it('opens Download at once, asking nothing again, once where Play goes could not be asked', async () => {
			switchState(on, 'download-at-once');
			const show = serve(40, 5);
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			const asked = show.state.asked;
			buttonWith(m.detail_download_button())!.click();
			await tick();
			expect(target.querySelector('[role="dialog"]')).not.toBeNull();
			expect(show.state.asked).toBe(asked);
		});

		it('reads a plain Play for the next show, never the label of the one before', async () => {
			switchState(on, 'show-to-show');
			const other = '72';
			let releaseOther!: () => void;
			const otherHeld = new Promise<void>((r) => (releaseOther = r));
			serve(41, 5);
			server.use(
				http.get(`${API_BASE}/api/kitsu/anime/${other}`, () =>
					HttpResponse.json<KitsuAnimeRef>({
						...kitsuRef(other, 'Other Show', 41),
						status: 'finished'
					})
				),
				http.get(`${API_BASE}/api/history/by-kitsu/:id`, ({ params }) =>
					HttpResponse.json<HistoryRowByKitsu | null>(
						params.id === other
							? { id: 'row-other', ep_no: '2', title: 'Other Show' }
							: { id: 'row-41', ep_no: '5', title: TITLE }
					)
				),
				http.get(`${API_BASE}/api/history/row-other/number`, () =>
					HttpResponse.json<HistoryNumber | null>({ ep_no: '2' })
				),
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					if (body.asks.some((a) => a.kitsu_id === other)) await otherHeld;
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				})
			);
			app = mount(DetailPage, { target });
			await until(
				() => buttonWith(m.detail_play_button_resume({ episode: '6' })) !== null,
				'Play to name episode 6'
			);
			setParams({ id: other });
			await until(() => (target.textContent ?? '').includes('Other Show'), 'the other show');
			expect(playButton()!.textContent).not.toContain(
				m.detail_play_button_resume({ episode: '6' })
			);
			expect(playButton()!.textContent).toContain(m.detail_play_button_play());
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			releaseOther();
			await until(
				() => buttonWith(m.detail_play_button_resume({ episode: '3' })) !== null,
				'Play to name episode 3'
			);
		});

		it('passes over a Play click still waiting when Download opens at once', async () => {
			switchState(on, 'download-passes-over');
			const show = serve(42, 5);
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			show.state.holding = true;
			show.state.failing = false;
			playButton()!.click();
			await tick();
			buttonWith(m.detail_download_button())!.click();
			await tick();
			expect(target.querySelector('[role="dialog"]')).not.toBeNull();
			show.release();
			// The answer the Play click waited for lands, and is read.
			await until(() => playButton()?.getAttribute('aria-busy') !== 'true', 'the answer to land');
			await new Promise((r) => setTimeout(r, 200));
			expect(show.plays).toEqual([]);
		});

		it('shows Play busy while the answer is out', async () => {
			switchState(on, 'busy');
			const show = serve(33, 5);
			show.state.holding = true;
			show.state.failing = false;
			app = mount(DetailPage, { target });
			await until(() => playButton() !== null && show.state.asked > 0, 'the Play button');
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			show.release();
			await until(
				() => buttonWith(m.detail_play_button_resume({ episode: '6' })) !== null,
				'Play to name episode 6'
			);
			expect(playButton()!.getAttribute('aria-busy')).not.toBe('true');
		});

		it('opens the download dialog anyway, on the whole listed range', async () => {
			switchState(on, 'download');
			const show = serve(34, 5);
			app = mount(DetailPage, { target });
			// The page's question and its three asks again, all failed.
			await until(
				() => buttonWith(m.detail_download_button()) !== null && show.state.asked >= 4,
				'the question to fail'
			);
			buttonWith(m.detail_download_button())!.click();
			await until(() => target.querySelector('[role="dialog"]') !== null, 'the download dialog');
			await tick();
			expect(target.querySelector('[role="dialog"]')!.textContent).toContain(
				m.download_eyebrow_value_all({ count: 34 })
			);
		});

		it('opens Range on the whole listed range when where it goes cannot be asked', async () => {
			switchState(on, 'range');
			const show = serve(35, 5);
			app = mount(DetailPage, { target });
			await until(
				() => buttonWith(m.detail_download_button()) !== null && show.state.asked >= 4,
				'the question to fail'
			);
			buttonWith(m.detail_download_button())!.click();
			await until(() => target.querySelector('[role="dialog"]') !== null, 'the download dialog');
			const dialog = target.querySelector('[role="dialog"]')!;
			Array.from(dialog.querySelectorAll('button'))
				.find((b) => (b.textContent ?? '').includes(m.download_mode_range()))!
				.click();
			const input = (label: string) =>
				dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
			// Range asks again for where it opens, and falls back once that
			// fails too.
			await until(
				() => input(m.download_range_to_aria_label())?.value === '35',
				'the whole listed range'
			);
			expect(input(m.download_range_from_aria_label()).value).toBe('1');
		});

		it('says it could not check when the backend takes the question and never answers', async () => {
			switchState(on, 'hang-label');
			stepsBound.ms = 50;
			const show = serve(43, 5);
			show.state.hanging = true;
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			// The question and its three asks again, each given up.
			expect(show.state.asked).toBeGreaterThanOrEqual(4);
			expect(playButton()!.textContent).not.toContain(m.detail_play_button_episode_one());
			expect(playButton()!.getAttribute('aria-busy')).not.toBe('true');
		});

		it('shows a click busy while the backend never answers, then says so, and plays once it answers', async () => {
			switchState(on, 'hang-click');
			stepsBound.ms = 50;
			const show = serve(44, 5);
			show.state.hanging = true;
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			playButton()!.click();
			await tick();
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			await until(() => said().includes(m.detail_ep_recheck_failed()), 'the click to say so');
			expect(playButton()!.getAttribute('aria-busy')).not.toBe('true');
			expect(show.plays).toEqual([]);
			show.state.hanging = false;
			show.state.failing = false;
			playButton()!.click();
			await until(() => show.plays.length > 0, 'the play');
			expect(show.plays).toEqual(['6']);
		});

		it('opens Range on the whole listed range when the backend never answers where it goes', async () => {
			switchState(on, 'hang-range');
			stepsBound.ms = 50;
			const show = serve(45, 5);
			show.state.hanging = true;
			app = mount(DetailPage, { target });
			await until(unchecked, 'Play to say it could not check');
			buttonWith(m.detail_download_button())!.click();
			await until(() => target.querySelector('[role="dialog"]') !== null, 'the download dialog');
			const dialog = target.querySelector('[role="dialog"]')!;
			Array.from(dialog.querySelectorAll('button'))
				.find((b) => (b.textContent ?? '').includes(m.download_mode_range()))!
				.click();
			const input = (label: string) =>
				dialog.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
			await until(
				() => input(m.download_range_to_aria_label())?.value === '45',
				'the whole listed range'
			);
			expect(input(m.download_range_from_aria_label()).value).toBe('1');
		});
	});
}
