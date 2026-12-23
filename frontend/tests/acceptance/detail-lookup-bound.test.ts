// Acceptance: the show page's Play when the page's check of the show
// never answers.
//
// Play waits for the page's availability lookup: until it answers, the
// action row holds placeholders and Play names nothing. A lookup that
// never answers kept Play waiting for good. Play now waits for it a
// bound from when it is sent ($lib/availability/check-bound, a second
// here). Past it, Play says it could not check, names no episode, and a
// press asks the page's lookup again, with the bound again from its
// sending. A lookup that lands late names Play's episode then.
//
// Download was a placeholder for as long as the lookup was out. Past the
// same bound it is there too, and opens its dialog as after a lookup that
// failed.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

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
vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 1000 }));

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { __resetPlayCacheForTests } from '../../src/lib/play/play-cache';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type {
	AvailabilityResponse,
	Config,
	HistoryNumber,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '74';
const TITLE = 'Unanswered Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	__resetPlayCacheForTests();
	window.localStorage.clear();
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

/** The source's answer for a show of 12 episodes, all playing. */
function answer(on: boolean): AvailabilityResponse | ShowOffer {
	const released = availabilityAnswer({
		available: true,
		episode_count: 12,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		...released,
		known_upto: 12,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: 'r12'
	};
}

/** The show page's backend for a show of 12 episodes watched to 10. The
 *  page's checks of the show are answered only once `answering` is set:
 *  each one asked before is held for good, or until `held` settles when
 *  a case sets it. */
function serveShow(on: boolean) {
	const state: {
		asked: number;
		answering: boolean;
		failing: boolean;
		held: Promise<void> | null;
	} = {
		asked: 0,
		answering: false,
		failing: false,
		held: null
	};
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({ ...kitsuRef(KITSU_ID, TITLE, 12), status: 'finished' })
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(12))
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>({ id: 'row-bound', ep_no: '10', title: TITLE })
		),
		http.get(`${API_BASE}/api/history/row-bound/number`, () =>
			HttpResponse.json<HistoryNumber | null>({ ep_no: '10' })
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async () => {
			state.asked += 1;
			if (state.failing) return errorAnswer(500);
			if (!state.answering) await (state.held ?? new Promise<never>(() => {}));
			return HttpResponse.json<AvailabilityResponse | ShowOffer>(answer(on));
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return state;
}

const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
/** The placeholders the action row holds while the lookup is out. */
const placeholder = () => target.querySelector<HTMLElement>('.action-skels');
/** The Play button, whatever it reads. */
const playButton = () => target.querySelector<HTMLButtonElement>('button.btn-glass');
/** Play, saying it could not check. */
const unchecked = () => {
	const b = playButton();
	return b && words(b).includes(m.detail_play_unchecked()) ? b : null;
};

/** The Download button, once it is one. */
const downloadButton = () => target.querySelector<HTMLButtonElement>('.actions button.btn-outline');
const dialog = () => document.querySelector<HTMLElement>('.dl-card');
/** The dialog's Start download. */
const startButton = () =>
	Array.from(dialog()!.querySelectorAll('button')).find(
		(b) => words(b) === m.download_button_confirm()
	)!;
/** What the open dialog says, and whether it can start. */
const dialogStanding = () => ({ says: words(dialog()), starts: !startButton().disabled });

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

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
	describe(`the show page's Play whose lookup never answers, with the switch ${on ? 'on' : 'off'}`, () => {
		it('names where Play goes once a check out past the bound lands, naming nothing before', async () => {
			// The backend answers the check late: past the bound, the page
			// says it could not check, then names the episode when the
			// check lands, with no press and nothing named before.
			switchState(on, 'lookup-bound-late');
			const show = serveShow(on);
			let land!: () => void;
			show.held = new Promise<void>((r) => (land = r));
			const said: string[] = [];
			const observer = new MutationObserver(() => said.push(words(playButton())));
			observer.observe(target, {
				subtree: true,
				childList: true,
				attributes: true,
				characterData: true
			});
			app = mount(DetailPage, { target });
			await until(() => unchecked() !== null, 'Play to say it could not check', 3000);
			land();
			// What Play reads at each poll is recorded beside what the
			// observer reports: the observer alone has come back holding
			// nothing with a number, under load, though Play named the
			// episode.
			await until(() => {
				said.push(words(playButton()));
				return words(playButton()).includes(m.detail_play_button_resume({ episode: '11' }));
			}, 'Play to name episode 11');
			observer.disconnect();
			expect(show.asked).toBe(1);
			expect(unchecked()).toBeNull();
			// Episode 11 is the only episode Play ever named.
			const named = said.filter((w) => /\d/.test(w));
			expect(named.length).toBeGreaterThan(0);
			for (const w of named) expect(w).toContain(m.detail_play_button_resume({ episode: '11' }));
		});

		it('says it could not check past the bound, and a press asks again, bounded again', async () => {
			switchState(on, 'lookup-bound');
			const show = serveShow(on);
			app = mount(DetailPage, { target });
			await until(() => placeholder() !== null && show.asked === 1, 'the lookup out');
			// Within the bound: Play waits, as a placeholder.
			await pause(300);
			expect(unchecked()).toBeNull();
			// Past it: Play says it could not check, names no episode, and
			// can be pressed.
			await until(() => unchecked() !== null, 'Play to say it could not check', 3000);
			const said = words(unchecked());
			expect(said).toContain(m.detail_play_button_play());
			expect(said).toContain(m.detail_ep_held_again());
			expect(said).not.toContain(m.detail_play_button_resume({ episode: '11' }));
			expect(unchecked()!.disabled).toBe(false);
			expect(unchecked()!.getAttribute('aria-busy')).not.toBe('true');
			// A press asks the page's lookup again: Play waits once more,
			// then, still unanswered past the bound, says so again.
			unchecked()!.click();
			await until(() => show.asked === 2, 'the lookup asked again');
			await until(() => unchecked() === null && placeholder() !== null, 'Play waiting again');
			await pause(300);
			expect(unchecked()).toBeNull();
			await until(() => unchecked() !== null, 'Play to say it could not check again', 3000);
			// Asked again and answered: Play names where it goes.
			show.answering = true;
			unchecked()!.click();
			await until(
				() => words(playButton()).includes(m.detail_play_button_resume({ episode: '11' })),
				'Play to name episode 11'
			);
			expect(unchecked()).toBeNull();
			expect(show.asked).toBe(3);
		});

		it('opens the download dialog past the bound, as after a check that failed', async () => {
			// What the dialog is after a check that failed.
			switchState(on, 'lookup-bound-download');
			const failed = serveShow(on);
			failed.failing = true;
			app = mount(DetailPage, { target });
			await until(() => downloadButton() !== null, 'Download after a failed check');
			expect(placeholder()).toBeNull();
			downloadButton()!.click();
			await until(() => dialog() !== null && dialogStanding().starts, 'the dialog');
			const afterFailure = dialogStanding();
			unmount(app);

			const show = serveShow(on);
			let land!: () => void;
			show.held = new Promise<void>((r) => (land = r));
			app = mount(DetailPage, { target });
			await until(() => placeholder() !== null && show.asked === 1, 'the lookup out');
			await pause(300);
			expect(downloadButton()).toBeNull();
			await until(() => unchecked() !== null, 'Play to say it could not check', 3000);
			// Nothing in the row waits any more, and Download is a button.
			expect(placeholder()).toBeNull();
			const button = downloadButton();
			expect(button?.disabled).toBe(false);
			button!.click();
			await until(() => dialog() !== null && dialogStanding().starts, 'the dialog');
			expect(dialogStanding()).toEqual(afterFailure);
			// The check landing under the dialog leaves it open, and the button
			// it goes back to in place.
			land();
			await until(
				() => words(playButton()).includes(m.detail_play_button_resume({ episode: '11' })),
				'Play to name episode 11'
			);
			expect(dialog()).not.toBeNull();
			expect(downloadButton()).toBe(button);
			expect(show.asked).toBe(1);
		});
	});
}
