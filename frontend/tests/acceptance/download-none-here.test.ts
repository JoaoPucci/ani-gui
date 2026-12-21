// Acceptance: the download dialog once the source answers that it does not
// have the show in the audio the page plays.
//
// Both pages went on offering All and Range by the announced total, or by
// Kitsu's list, with Start download on: 24 dubbed episodes of a show that
// has no dub. Neither starts anything now, and the dialog says why. "This
// episode" in the player downloads the video on screen, in the audio it
// plays in. An answer still waiting on a source
// is no such answer, and the dialog says it is checking.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { forgetNavigationListeners } from './navigation';
import { m } from '../../src/lib/paraglide/messages';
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
vi.mock('$lib/account/push-watched', () => ({
	syncWatchedToTrackers: vi.fn(async () => {})
}));
vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 1000 }));

import DownloadDock from '../../src/lib/components/DownloadDock.svelte';
import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { downloadStore } from '../../src/lib/download/store.svelte';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import type { ShowOffer } from '../../src/lib/availability/offer';
import type { OtherAudio, OtherAudioAsk, Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '7395';
const TITLE = 'No Dub Show';
const SUB_COUNT = 90;
const DUB_COUNT = 70;
const TICKET = 63;
/** A page of Kitsu's list, full: the list goes on and counts nothing. */
const KITSU_PAGE = 20;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	forgetNavigationListeners();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean) {
	factsSeen(`none-here-${on}-before`);
	factsSeen(`none-here-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
}

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

function answered(on: boolean, count: number | null, pending = false) {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return HttpResponse.json<AvailabilityResponse | ShowOffer>(released);
	return HttpResponse.json<AvailabilityResponse | ShowOffer>(
		{
			...released,
			known_upto: count ?? 0,
			also_playable: [],
			withheld: [],
			pending,
			revision: `r${count}-${pending}`
		},
		pending ? { headers: { 'x-ani-gui-refill': String(TICKET) } } : undefined
	);
}

const kitsuEpisodes = (first: number): KitsuEpisode[] =>
	Array.from({ length: KITSU_PAGE }, (_, i) => ({
		id: `ep-${first + i}`,
		number: first + i,
		relative_number: first + i,
		canonical_title: `Episode ${first + i}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: '2019-01-01',
		season_number: null
	}));

/** The backend of a show Kitsu announces `announced` episodes of, asked
 *  about its episodes through `check`. `other` answers whether what is
 *  kept has it in the other audio than `mode`. */
function serve(
	check: (mode: string | undefined) => Promise<ReturnType<typeof answered>>,
	settings: () => Promise<Config> = async () => appConfig(),
	{
		announced = null,
		other = async () => null
	}: { announced?: number | null; other?: (mode: string) => Promise<boolean | null> } = {}
) {
	const seen = { otherAsked: [] as string[] };
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => HttpResponse.json<Config>(await settings())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: announced,
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) => {
			const n = Number(new URL(request.url).searchParams.get('page') ?? '1');
			return HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes((n - 1) * KITSU_PAGE + 1));
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as { mode?: string };
			return check(mode);
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl')),
		http.post(`${API_BASE}/api/availability/other-audio`, async ({ request }) => {
			const { mode } = (await request.json()) as OtherAudioAsk;
			seen.otherAsked.push(mode);
			return HttpResponse.json<OtherAudio>({ show: await other(mode), episode: null });
		})
	);
	return seen;
}

/** Something the backend holds until `land`. */
function held() {
	let land!: () => void;
	const landed = new Promise<void>((r) => (land = r));
	return { landed, land };
}

const words = (el: Element | null | undefined) =>
	(el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const dialog = () =>
	document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="dl-confirm-title"]');
const dialogButton = (label: string) =>
	Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
		words(b).includes(label)
	)!;
const confirm = () => dialogButton(m.download_button_confirm());
const pressed = (label: string) => dialogButton(label).getAttribute('aria-pressed') === 'true';
const allTip = () => {
	const tip = dialog()?.querySelector('[role="tooltip"]');
	return tip ? words(tip) : null;
};
const range = () =>
	Array.from(dialog()!.querySelectorAll<HTMLInputElement>('.dl-input-num')).map((i) => i.value);

/** The show page's dialog open. */
async function openOnShowPage() {
	setUrl(`/anime/${KITSU_ID}`);
	app = mount(DetailPage, { target });
	const download = () =>
		Array.from(target.querySelectorAll<HTMLButtonElement>('button.btn-outline')).find((b) =>
			words(b).includes(m.detail_download_button())
		);
	await until(() => download()?.disabled === false, 'Download offered');
	download()!.click();
	await until(() => dialog() !== null, 'the download dialog');
}

/** The player's dialog open, on episode 3. */
async function openOnPlayer(extra: Record<string, string> = {}) {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4', ...extra });
	app = mount(PlayPage, { target });
	const more = () =>
		target.querySelector<HTMLButtonElement>(`button[aria-label="${m.play_more_aria_label()}"]`);
	await until(() => words(target).includes(TITLE) && more() !== null, 'the player');
	await until(() => {
		if (dialog() !== null) return true;
		more()!.click();
		flushSync();
		const item = Array.from(
			target.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]')
		).find((b) => words(b).includes(m.play_controls_menu_download()));
		if (item && !item.disabled) item.click();
		flushSync();
		return dialog() !== null;
	}, 'the download dialog');
}

const pages = [
	['the show page', openOnShowPage],
	['the player', () => openOnPlayer()]
] as const;

/** The source's answer that it does not have the show, `pending` while a
 *  source is still being read. */
function notThere(on: boolean, pending = false): ReturnType<typeof answered> {
	const released = availabilityAnswer({
		available: false,
		episode_count: null,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return HttpResponse.json<AvailabilityResponse | ShowOffer>(released);
	return HttpResponse.json<AvailabilityResponse | ShowOffer>(
		{
			...released,
			known_upto: 0,
			also_playable: [],
			withheld: [],
			pending,
			revision: `none-${pending}`
		},
		pending ? { headers: { 'x-ani-gui-refill': String(TICKET) } } : undefined
	);
}

/** The audio the dialog names beside the episode, if it names one. */
const audioNamed = () => dialog()!.querySelector('.dl-eyebrow-audio')?.textContent ?? null;
/** The audio the downloads panel names on the newest download's row. */
function panelAudio(): string | null {
	const dock = mount(DownloadDock, { target });
	flushSync();
	target.querySelector<HTMLButtonElement>('button[aria-controls="dl-dock-pop"]')!.click();
	flushSync();
	const row = document.querySelector('#dl-dock-pop .dl-row')!;
	expect(words(row)).toContain(TITLE);
	const named = row.querySelector('.dl-row-audio')?.textContent ?? null;
	unmount(dock);
	return named;
}
const status = () => words(dialog()!.querySelector('[role="status"]'));
const inputs = () => Array.from(dialog()!.querySelectorAll<HTMLInputElement>('input.dl-input-num'));
function press(label: string) {
	dialogButton(label).click();
	flushSync();
}

/** Neither All nor Range starts anything, both saying `why`. */
function offersNone(why: string) {
	expect(allTip()).toBe(why);
	expect(dialogButton(m.download_mode_all()).querySelector('.dl-mode-num')).toBeNull();
	press(m.download_mode_range());
	expect(range()).toEqual(['', '']);
	expect(inputs().map((i) => i.disabled)).toEqual([true, true]);
	expect(dialog()!.querySelector('.dl-range-total')).toBeNull();
	expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
	expect(status()).toBe(why);
	expect(confirm().disabled).toBe(true);
	expect(confirm().getAttribute('aria-busy')).toBeNull();
}

for (const on of [false, true]) {
	describe(`the download dialog for an audio the show lacks, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		/** The dialog open on the subtitles' count, then the Settings naming
		 *  the dub, which the show lacks. */
		async function turnToDub(
			open: () => Promise<void>,
			opts: Parameters<typeof serve>[2],
			before: () => void | Promise<void> = () => {}
		) {
			const settings = held();
			const seen = serve(
				async (mode) => (mode === 'dub' ? notThere(on) : answered(on, SUB_COUNT)),
				async () => {
					await settings.landed;
					return appConfig('dub');
				},
				opts
			);
			await open();
			await until(() => allTip() === null, 'All to be offered');
			await before();
			settings.land();
			await until(() => allTip() !== null && allTip() !== m.download_range_checking(), 'the "no"');
			return seen;
		}

		describe.each(pages)('on %s', (name, open) => {
			const unknown =
				name === 'the player' ? m.download_disabled_all_tooltip() : m.detail_unavailable_message();

			it.each([24, null])('starts neither All nor Range, with %s announced', async (announced) => {
				await turnToDub(open, { announced });
				offersNone(unknown);
			});

			it('names the audio the show does have, where what is kept says so', async () => {
				await turnToDub(open, { announced: 24, other: async () => true });
				await until(() => allTip() === m.play_error_stream_unavailable_in_dub(), 'the words');
				offersNone(m.play_error_stream_unavailable_in_dub());
			});

			it('keeps a range typed before, and does not start it', async () => {
				await turnToDub(open, { announced: 24 }, async () => {
					press(m.download_mode_range());
					await until(() => range()[1] !== '', 'the opening range');
					inputs().forEach((el, i) => {
						el.value = ['3', '15'][i];
						el.dispatchEvent(new Event('input', { bubbles: true }));
					});
					flushSync();
				});
				expect(range()).toEqual(['3', '15']);
				expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
				expect(status()).toBe(unknown);
				expect(confirm().disabled).toBe(true);
			});
		});

		it('says so under All, chosen in the player before the answer', async () => {
			await turnToDub(
				() => openOnPlayer(),
				{ announced: 24 },
				() => press(m.download_mode_all())
			);
			expect(pressed(m.download_mode_all())).toBe(true);
			expect(status()).toBe(m.download_disabled_all_tooltip());
			expect(words(dialog())).not.toContain(m.download_hint_all_unknown());
			expect(confirm().disabled).toBe(true);
		});

		it('still downloads the episode playing', async () => {
			await turnToDub(() => openOnPlayer(), { announced: 24 });
			expect(pressed(m.download_mode_this_episode())).toBe(true);
			expect(confirm().disabled).toBe(false);
			confirm().click();
			expect(downloadStore.items.at(-1)).toMatchObject({ episode: '3', mode: 'dub' });
		});
	});
}

for (const on of [false, true]) {
	describe(`"This episode" for a video that fell back to the subtitles, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it.each([
			['the show has no dub', false],
			['the show has a dub', true]
		])('downloads the subtitled file on screen, where %s', async (_what, dub) => {
			serve(
				async () => (dub ? answered(on, DUB_COUNT) : notThere(on)),
				async () => appConfig('dub'),
				{ announced: SUB_COUNT }
			);
			await openOnPlayer({ audio: 'sub' });
			await until(() => allTip() !== m.download_range_checking(), "the dub's check");
			expect(pressed(m.download_mode_this_episode())).toBe(true);
			// The dub is chosen, so the dialog and the downloads panel say
			// which audio this file is in.
			expect(audioNamed()).toBe(m.app_audio_sub());
			confirm().click();
			expect(downloadStore.items.at(-1)).toMatchObject({ episode: '3', mode: 'sub' });
			expect(panelAudio()).toBe(m.app_audio_sub());
		});

		it('names no audio for an episode that plays in the one chosen', async () => {
			serve(
				async () => answered(on, DUB_COUNT),
				async () => appConfig('dub'),
				{ announced: SUB_COUNT }
			);
			await openOnPlayer();
			await until(() => allTip() === null, 'All to be offered');
			expect(audioNamed()).toBeNull();
			confirm().click();
			expect(downloadStore.items.at(-1)).toMatchObject({ episode: '3', mode: 'dub' });
			expect(panelAudio()).toBeNull();
		});

		it('leaves All to the audio chosen for the show', async () => {
			serve(
				async () => answered(on, DUB_COUNT),
				async () => appConfig('dub'),
				{ announced: SUB_COUNT }
			);
			await openOnPlayer({ audio: 'sub' });
			await until(() => allTip() === null, 'All to be offered');
			press(m.download_mode_all());
			expect(audioNamed()).toBeNull();
			confirm().click();
			expect(downloadStore.items.at(-1)).toMatchObject({ episode: `1-${DUB_COUNT}`, mode: 'dub' });
			expect(panelAudio()).toBeNull();
		});
	});
}

describe('the download dialog while one source has not answered', () => {
	it.each(pages)('is checking, then offers what that source has, on %s', async (_page, open) => {
		switchState(true);
		const settings = held();
		const source = held();
		let dubChecks = 0;
		serve(
			async (mode) => {
				if (mode !== 'dub') return answered(true, SUB_COUNT);
				dubChecks += 1;
				return dubChecks === 1 ? notThere(true, true) : answered(true, DUB_COUNT);
			},
			async () => {
				await settings.landed;
				return appConfig('dub');
			},
			{ announced: SUB_COUNT }
		);
		server.use(
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await source.landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		await open();
		await until(() => allTip() === null, 'All to be offered');
		press(m.download_mode_range());
		settings.land();
		await until(() => dubChecks === 1, "the dub's check");
		await pause(100);
		expect(status()).toBe(m.download_range_checking());
		expect(confirm().getAttribute('aria-busy')).toBe('true');
		source.land();
		await until(() => range().join('-') === `1-${DUB_COUNT}`, "the dub's range");
		expect(allTip()).toBeNull();
		expect(confirm().disabled).toBe(false);
	});
});

describe("the player's question about the other audio", () => {
	const fromSub = m.play_error_stream_unavailable_in_dub;

	it('is not asked with the dialog closed, and is asked once as it opens', async () => {
		const seen = serve(
			async () => notThere(false),
			async () => appConfig('dub'),
			{
				announced: 24,
				other: async () => true
			}
		);
		await openOnPlayer();
		await until(() => allTip() === fromSub(), 'the words');
		expect(seen.otherAsked).toEqual(['dub']);
		press(m.download_button_cancel());
		await until(() => dialog() === null, 'the dialog closed');
		await pause(100);
		expect(seen.otherAsked).toEqual(['dub']);
	});

	it('is not asked for a page whose dialog never opened', async () => {
		let checked = false;
		const seen = serve(
			async () => {
				checked = true;
				return notThere(false);
			},
			async () => appConfig('dub'),
			{ announced: 24 }
		);
		setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4' });
		app = mount(PlayPage, { target });
		await until(() => checked, 'the check');
		await pause(150);
		expect(seen.otherAsked).toEqual([]);
	});

	it('is not asked for a show the source has', async () => {
		const seen = serve(async () => answered(false, SUB_COUNT));
		await openOnPlayer();
		await until(() => allTip() === null, 'All to be offered');
		await pause(100);
		expect(seen.otherAsked).toEqual([]);
	});

	it('is not asked where the video fell back to the other audio, which answers it', async () => {
		const seen = serve(
			async () => notThere(false),
			async () => appConfig('dub'),
			{
				announced: 24
			}
		);
		await openOnPlayer({ audio: 'sub' });
		await until(() => allTip() === fromSub(), 'the words');
		await pause(100);
		expect(seen.otherAsked).toEqual([]);
	});

	it('has an answer dropped that lands after the audio changed', async () => {
		// Neither audio is there. The answer about the dub, asked for the
		// subtitles, says nothing of what the subtitles hold.
		const settings = held();
		const late = held();
		const seen = serve(
			async () => notThere(false),
			async () => {
				await settings.landed;
				return appConfig('dub');
			},
			{
				announced: 24,
				other: async (mode) => {
					if (mode !== 'sub') return null;
					await late.landed;
					return true;
				}
			}
		);
		await openOnPlayer();
		await until(() => seen.otherAsked.length === 1, 'the question for the subtitles');
		settings.land();
		await until(() => seen.otherAsked.length === 2, 'the question for the dub');
		expect(seen.otherAsked).toEqual(['sub', 'dub']);
		late.land();
		await pause(150);
		expect(allTip()).toBe(m.download_disabled_all_tooltip());
	});
});
