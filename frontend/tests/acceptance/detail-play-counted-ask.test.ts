// Acceptance: the show page's Play names only the answer to the
// question the page will act on.
//
// Play asks the backend's steps route (`POST /api/availability/steps`)
// where it goes, with the show's episode count as its cap. That count is
// the source's, which lands with the availability answer; until then the
// page knows only Kitsu's, or none. An answer to a question asked with
// another count can name another episode: for a show Kitsu counts 12
// episodes, the source 10, watched to 10, Kitsu's count leads on to 11
// where the source's says Replay 10. With the video sources on, 11 is
// then past what plays, and the button would say so.
//
// So Play draws only an answer to the question asked with the count it
// acts on: before that answer it reads a plain "Play", busy, as it does
// before any answer, and it says nothing about the episode being held.
// A click in that time waits for the answer and plays the episode it
// names, as before.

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

import { goto } from '$app/navigation';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { toastStore } from '../../src/lib/toasts/store.svelte';
import { downloadStore } from '../../src/lib/download/store.svelte';

import type {
	AvailabilityResponse,
	Config,
	CreateSessionResponse,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsk, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, sessionAnswer } from '../answers';

const KITSU_ID = '73';
const TITLE = 'Counted Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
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

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
// The question asked again, held until the case ends.
let releaseAgain: () => void = () => {};
afterEach(() => releaseAgain());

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

/** Whether `ask` is the show page's own question about where Play
 *  goes: it names the history, and no episode playing nor a download. */
const pageAsk = (ask: StepsAsk) =>
	'last_watched' in ask && ask.playing === undefined && ask.download_max === undefined;

/** The show page's backend for a show Kitsu counts `kitsuCount`
 *  episodes of and the source `sourceCount`, watched to `watched`. The
 *  availability answer is held until `releaseCount`, and the answer to
 *  a question asked with the source's count until `releaseCounted`.
 *  Records the caps of the page's own questions and the plays it
 *  starts. */
function serveShow(kitsuCount: number, sourceCount: number, watched: number) {
	const caps: (number | null | undefined)[] = [];
	const plays: string[] = [];
	let releaseCount!: () => void;
	const countHeld = new Promise<void>((r) => (releaseCount = r));
	let releaseCounted!: () => void;
	const countedHeld = new Promise<void>((r) => (releaseCounted = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, kitsuCount),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(kitsuCount))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>({
				id: 'row-counted',
				ep_no: String(watched),
				title: TITLE
			})
		),
		http.get(`${API_BASE}/api/history/row-counted/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: String(watched) })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async () => {
			await countHeld;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: sourceCount,
					extra_episodes: [],
					episode_count_approximate: false
				})
			);
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			const own = body.asks.filter(pageAsk);
			for (const ask of own) caps.push(ask.cap);
			if (own.some((ask) => ask.cap === sourceCount)) await countedHeld;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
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
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 }))
	);
	return { caps, plays, releaseCount, releaseCounted };
}

/** What the source answers for the show in one audio: `count`
 *  episodes play; with the video sources on, the ones after it up to
 *  `upTo` exist and cannot be played now. */
function audioAnswer(on: boolean, count: number, upTo: number): AvailabilityResponse | ShowOffer {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		...released,
		known_upto: upTo,
		also_playable: [],
		withheld: count < upTo ? [{ from: count + 1, to: upTo, reason: 'not_hosted_yet' }] : [],
		pending: false,
		revision: `r${count}`
	};
}

/** The show page's backend for a show Kitsu counts 12 episodes of,
 *  watched to 10, whose source answers `sub` in the subtitles and `dub`
 *  in the dub. The dub's availability answer is held until
 *  `releaseDub`, and the answer to a question asked in the dub until
 *  `releaseDubSteps`. */
function serveAudios(
	sub: () => AvailabilityResponse | ShowOffer,
	dub: () => AvailabilityResponse | ShowOffer
) {
	let releaseDub!: () => void;
	const dubHeld = new Promise<void>((r) => (releaseDub = r));
	let releaseDubSteps!: () => void;
	const dubStepsHeld = new Promise<void>((r) => (releaseDubSteps = r));
	const dubAsked = { count: 0 };
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>({ id: 'row-audio', ep_no: '10', title: TITLE })
		),
		http.get(`${API_BASE}/api/history/row-audio/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: '10' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { mode?: string };
			if (body.mode !== 'dub') return HttpResponse.json<AvailabilityResponse | ShowOffer>(sub());
			await dubHeld;
			return HttpResponse.json<AvailabilityResponse | ShowOffer>(dub());
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			if (body.asks.some((ask) => pageAsk(ask) && ask.mode === 'dub')) {
				dubAsked.count += 1;
				await dubStepsHeld;
			}
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { releaseDub, releaseDubSteps, dubAsked };
}

/** The show page of a show with no audio of its own, whose Settings,
 *  saying dub, are read only after the page checked the show in the
 *  subtitles, and whose history row's number, read again once that
 *  check is in, is held: a click on Play or Download waits for it, under
 *  the page's busy overlay. Nothing the viewer does can change the audio
 *  then; the Settings read landing does. */
function serveLateDub(on: boolean) {
	const show = serveAudios(
		() => audioAnswer(on, 10, 10),
		() => audioAnswer(on, 10, 10)
	);
	let releaseSettings!: () => void;
	const settingsHeld = new Promise<void>((r) => (releaseSettings = r));
	let releaseNumber!: () => void;
	const numberHeld = new Promise<void>((r) => (releaseNumber = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await settingsHeld;
			return HttpResponse.json<Config>(appConfig('dub'));
		}),
		http.get(`${API_BASE}/api/history/row-audio/number`, async () => {
			await numberHeld;
			return HttpResponse.json<HistoryNumber | null>({ ep_no: '10' });
		})
	);
	return {
		/** The page is up on its check in the subtitles, Play naming no
		 *  episode: what it names waits for the audio it is asked in. */
		ready: async () => {
			await until(
				() => playButton() !== null && downloadButton()?.disabled === false,
				'Play and Download'
			);
			expect(words(playButton())).not.toContain(m.detail_play_button_replay({ episode: '10' }));
		},
		/** The Settings land, the page's audio turns to dub and its check
		 *  goes out; then the row's number lands, ending the click's wait. */
		async changeAudio() {
			await pause(20);
			releaseSettings();
			await pause(50);
			releaseNumber();
			await pause(200);
		},
		end() {
			show.releaseDub();
			show.releaseDubSteps();
		}
	};
}

/** Play as it is drawn now: the button, or its placeholder while the
 *  source's answer is out. */
const play = () => playButton() ?? target.querySelector<HTMLElement>('.action-skel');
const dubButton = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.seg-btn')).find(
		(b) => words(b) === m.app_audio_dub()
	) ?? null;

/** The placeholder the Play button is drawn as before the count. */
const placeholder = () => target.querySelector<HTMLElement>('.action-skels');
/** The Play button: the one that plays, whatever it reads. */
const playButton = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
const downloadButton = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.btn-outline')).find((b) =>
		words(b).includes(m.detail_download_button())
	) ?? null;
/** The words `el` shows: what is hidden from the viewer, as the
 *  placeholder's words are (laid out so it wraps as the buttons will,
 *  never drawn, and hidden from assistive technology), is not read. */
const words = (el: Element | null) => {
	if (!el || el.closest('[aria-hidden="true"]')) return '';
	const shown = el.cloneNode(true) as Element;
	for (const hidden of shown.querySelectorAll('[aria-hidden="true"]')) hidden.remove();
	return (shown.textContent ?? '').replace(/\s+/g, ' ').trim();
};

/** Play reads a plain "Play": no episode, no word on its being held.
 *  Its placeholder shows no words at all. */
function readsPlainPlay(el: Element | null) {
	const text = words(el);
	if (el?.closest('.action-skels')) expect(text).toBe('');
	else expect(text).toContain(m.detail_play_button_play());
	expect(text).not.toContain(m.detail_play_button_resume({ episode: '11' }));
	expect(text).not.toContain(m.detail_play_button_replay({ episode: '10' }));
	expect(text).not.toContain(m.detail_ep_held());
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
	describe(`the show page's Play, with the switch ${on ? 'on' : 'off'}`, () => {
		it('names no episode from a question asked before the count, and asks none', async () => {
			switchState(on, 'counted');
			const show = serveShow(12, 10, 10);
			app = mount(DetailPage, { target });
			await until(() => placeholder() !== null, 'the placeholder');
			// The details and the history row are in; the count is not.
			await pause(100);
			readsPlainPlay(placeholder());
			expect(show.caps).toEqual([]);

			show.releaseCount();
			await until(() => playButton() !== null, 'the Play button');
			await until(() => show.caps.length > 0, 'the question with the count');
			await pause(50);
			// The question asked with the count is out: Play waits for it.
			readsPlainPlay(playButton());
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			expect(playButton()!.classList.contains('btn-held')).toBe(false);
			expect(show.caps).toEqual([10]);

			// A click meanwhile waits for the answer, and plays what it names.
			playButton()!.click();
			await pause(50);
			expect(show.plays).toEqual([]);
			show.releaseCounted();
			await until(() => show.plays.length > 0, 'the play');
			expect(show.plays).toEqual(['10']);
			await until(
				() => words(playButton()).includes(m.detail_play_button_replay({ episode: '10' })),
				'Play to name the replay'
			);
			expect(show.caps).toEqual([10]);
		});

		it('names no episode while the same question is asked again, and names it once answered', async () => {
			// With the switch on, the answer says when to ask again (it read
			// something that lapses), and the page asks the same question
			// again then: Play draws nothing from the lapsed answer, which
			// that question may not give again, and reads a plain "Play",
			// busy, until it is answered. With the switch off nothing lapses.
			switchState(on, 'again');
			const show = serveShow(12, 12, 10);
			show.releaseCount();
			show.releaseCounted();
			let asked = 0;
			const held = new Promise<void>((r) => (releaseAgain = r));
			server.use(
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					const steps = fakeSteps(body.asks);
					if (!body.asks.some(pageAsk)) return HttpResponse.json<{ steps: Steps[] }>({ steps });
					asked += 1;
					if (asked > 1) await held;
					return HttpResponse.json<{ steps: Steps[] }>({
						steps: on ? steps.map((x) => ({ ...x, recheck_in: 1 })) : steps
					});
				})
			);
			app = mount(DetailPage, { target });
			await until(
				() => words(playButton()).includes(m.detail_play_button_resume({ episode: '11' })),
				'Play to name episode 11'
			);
			// Past the second the answer holds for.
			await pause(1500);
			if (!on) {
				expect(words(playButton())).toContain(m.detail_play_button_resume({ episode: '11' }));
				return;
			}
			expect(asked).toBe(2);
			readsPlainPlay(playButton());
			expect(playButton()!.getAttribute('aria-busy')).toBe('true');
			releaseAgain();
			await until(
				() => words(playButton()).includes(m.detail_play_button_resume({ episode: '11' })),
				'Play to name episode 11 again'
			);
		});

		it("names no episode from the other audio's answer while the new audio's is out", async () => {
			switchState(on, 'audio');
			// The subtitles: 10 play and, with the sources on, 11 and 12
			// are held back, so Play names 11 and says it is held. The dub:
			// 10 play, and Play replays 10.
			const show = serveAudios(
				() => (on ? audioAnswer(true, 10, 12) : audioAnswer(false, 12, 12)),
				() => audioAnswer(on, 10, 10)
			);
			app = mount(DetailPage, { target });
			await until(
				() => words(playButton()).includes(m.detail_play_button_resume({ episode: '11' })),
				'Play to name episode 11'
			);
			if (on) expect(words(playButton())).toContain(m.detail_ep_held());

			dubButton()!.click();
			// The dub's count is out.
			await pause(100);
			readsPlainPlay(play());
			show.releaseDub();
			await until(() => show.dubAsked.count > 0, "the question in the dub's count");
			await pause(50);
			// The question in the dub is out.
			readsPlainPlay(play());
			expect(play()!.getAttribute('aria-busy')).toBe('true');
			show.releaseDubSteps();
			await until(
				() => words(playButton()).includes(m.detail_play_button_replay({ episode: '10' })),
				'Play to name the replay'
			);
			expect(words(playButton())).not.toContain(m.detail_ep_held());
		});

		it('drops a Play click that waited on the row while the audio changed', async () => {
			switchState(on, 'audio-click');
			const late = serveLateDub(on);
			app = mount(DetailPage, { target });
			await late.ready();
			const before = toastStore.items.length;
			playButton()!.click();
			await late.changeAudio();
			// The click no longer has a count to act on: it goes nowhere,
			// and says nothing failed.
			expect(toastStore.items.slice(before).map((t) => t.message)).toEqual([]);
			expect(vi.mocked(goto)).not.toHaveBeenCalled();
			late.end();
		});

		it('downloads in the audio the Settings name, though the dialog opened before they landed', async () => {
			// The dialog opens at once, in the audio the page reads before its
			// Settings land. Once they turn the page to dub, the dialog waits
			// for the dub's check, naming no count and Start download busy,
			// and what it then starts is the dub, as the page now reads.
			switchState(on, 'audio-download-sent');
			const late = serveLateDub(on);
			app = mount(DetailPage, { target });
			await late.ready();
			downloadButton()!.click();
			await tick();
			const dialog = () => target.querySelector<HTMLElement>('[role="dialog"]');
			expect(dialog()).not.toBeNull();
			await late.changeAudio();
			const confirm = () =>
				Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
					words(b).includes(m.download_button_confirm())
				) ?? null;
			// The dub's check is out: the dialog names no count, on All or in
			// Range, and Range's inputs hold nothing and take nothing.
			expect(words(dialog())).toContain(m.download_range_checking());
			expect(confirm()!.disabled).toBe(true);
			expect(confirm()!.getAttribute('aria-busy')).toBe('true');
			expect(dialog()!.querySelector('.dl-mode-num')).toBeNull();
			Array.from(dialog()!.querySelectorAll<HTMLButtonElement>('button'))
				.find((b) => words(b).includes(m.download_mode_range()))!
				.click();
			await pause(50);
			expect(words(dialog())).toContain(m.download_range_checking());
			expect(dialog()!.querySelector('.dl-mode-num')).toBeNull();
			// No total, whether "of N" or "max N".
			expect(dialog()!.querySelector('.dl-range-total')).toBeNull();
			for (const label of [m.download_range_from_aria_label(), m.download_range_to_aria_label()]) {
				const input = dialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
				expect(input.value).toBe('');
				expect(input.disabled).toBe(true);
			}
			expect(confirm()!.disabled).toBe(true);
			const before = downloadStore.items.length;
			late.end();
			await until(() => confirm()?.disabled === false, 'Start download to enable');
			confirm()!.click();
			await until(() => downloadStore.items.length > before, 'the download');
			expect(downloadStore.items.at(-1)!.mode).toBe('dub');
			for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
		});

		it('opens Download at once while the row Play goes on from is read again', async () => {
			// Download shows no episode of Play's on this page, so it waits
			// neither for the row nor for where Play goes.
			switchState(on, 'audio-download');
			const late = serveLateDub(on);
			app = mount(DetailPage, { target });
			await late.ready();
			const before = toastStore.items.length;
			downloadButton()!.click();
			await tick();
			expect(target.querySelector('[role="dialog"]')).not.toBeNull();
			await late.changeAudio();
			expect(toastStore.items.slice(before).map((t) => t.message)).toEqual([]);
			late.end();
		});
	});
}
