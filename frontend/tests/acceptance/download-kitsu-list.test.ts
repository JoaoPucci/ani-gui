// Acceptance: the count the download dialog goes by when the check of the
// show's episodes brings none, and what has aired does to a count.
//
// Kitsu's list counts a show then, when the list is known to be whole: it
// ends within a page of the show page's grid. The player's dialog went by
// the announced total alone, and said it could not check a show that has
// none, for a list its own episode strip had read. Both pages now go by
// one rule, and offer the same.
//
// What has aired lowers that count and never raises it: an airing
// schedule can belong to a longer entry of the show than the season on
// the page. With the switch on, a count the sources' check gives stands,
// since it shows they have the episodes: a season that ran long.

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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { downloadStore } from '../../src/lib/download/store.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AiringStatus,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	AvailabilityResponse,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '7394';
const TITLE = 'Listed Show';
/** A page of Kitsu's list. */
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
	factsSeen(`kitsu-list-${on}-before`);
	factsSeen(`kitsu-list-${on}`);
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

/** What the check answers with the switch `on`: the source carries the
 *  show and plays `count` episodes of it. */
function counted(on: boolean, count: number): AvailabilityResponse | ShowOffer {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		...released,
		known_upto: count,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: `r${count}`
	};
}

/** The backend of a show whose check fails, unless `checked` names the
 *  count it gives and the switch state it answers in: Kitsu announces
 *  `announced` episodes and lists `listed`, but the one `missing`, in a
 *  read that waits for `list`. With `aired` the show is still airing, and
 *  that many are out. The settings play it in `mode`. */
function serve(show: {
	announced: number | null;
	listed: number;
	missing?: number;
	aired?: number;
	mode?: 'sub' | 'dub';
	list?: () => Promise<ReturnType<typeof errorAnswer> | void>;
	checked?: { on: boolean; count: number };
}) {
	const {
		announced,
		listed,
		missing,
		aired = null,
		mode = 'sub',
		list = async () => {},
		checked
	} = show;
	const seen = { listReads: 0 };
	const row = (n: number): KitsuEpisode => ({
		id: `ep-${n}`,
		number: n,
		relative_number: n,
		canonical_title: `Episode ${n}`,
		synopsis: null,
		thumbnail: null,
		length: 24,
		airdate: aired !== null && n > aired ? '2099-01-01' : '2019-01-01',
		season_number: null
	});
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig(mode))),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: announced,
				status: aired === null ? 'finished' : 'current'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/:id`, () =>
			HttpResponse.json<AiringStatus>({
				aired,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
			seen.listReads += 1;
			const failed = await list();
			if (failed) return failed;
			const n = Number(new URL(request.url).searchParams.get('page') ?? '1');
			const all = Array.from({ length: listed }, (_, i) => row(i + 1)).filter(
				(r) => r.number !== missing
			);
			return HttpResponse.json<KitsuEpisode[]>(all.slice((n - 1) * KITSU_PAGE, n * KITSU_PAGE));
		}),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, () =>
			checked
				? HttpResponse.json<AvailabilityResponse | ShowOffer>(counted(checked.on, checked.count))
				: errorAnswer(503)
		),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return seen;
}

const words = (el: Element | null | undefined) =>
	(el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const dialog = () =>
	document.querySelector<HTMLElement>('[role="dialog"][aria-labelledby="dl-confirm-title"]');
const dialogButton = (label: string) =>
	Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
		words(b).includes(label)
	)!;
const allTip = () => {
	const tip = dialog()?.querySelector('[role="tooltip"]');
	return tip ? words(tip) : null;
};
const allCount = () => words(dialogButton(m.download_mode_all()).querySelector('.dl-mode-num'));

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

/** The player's dialog open, on `episode`, which `query` says more of. */
async function openOnPlayer(episode = '3', query: Record<string, string> = {}) {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode, kind: 'mp4', ...query });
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
	['the show page', () => openOnShowPage()],
	['the player', () => openOnPlayer()]
] as const;

for (const on of [false, true]) {
	describe(`the download dialog after a check that failed, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		describe.each(pages)('on %s', (_page, open) => {
			it.each([
				[null, 4, 4],
				[null, 8, 8],
				[null, 11, 11],
				[5, 8, 8],
				[5, 15, 15],
				[5, 20, 20],
				[24, 12, 24]
			])('with %s announced and %d listed, offers %d', async (announced, listed, offered) => {
				serve({ announced, listed });
				await open();
				await until(() => allCount() === String(offered), `All ${offered}`);
				await pause(50);
				expect(allCount()).toBe(String(offered));
				expect(allTip()).toBeNull();
			});

			it('refuses no episode listed after one the list leaves out', async () => {
				serve({ announced: 5, listed: 8, missing: 4 });
				await open();
				await until(() => allCount() === '8', 'All 8');
			});

			it('refuses no episode of a list without the first one, with nothing announced', async () => {
				serve({ announced: null, listed: 8, missing: 1 });
				await open();
				await until(() => allCount() === '8', 'All 8');
				dialogButton(m.download_mode_range()).click();
				const inputs = () => [
					...dialog()!.querySelectorAll<HTMLInputElement>('input.dl-input-num')
				];
				await until(() => inputs()[1]?.value === '8', 'the opening range');
				expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
				expect(dialogButton(m.download_button_confirm()).disabled).toBe(false);
			});

			it('takes no list for whole that leaves one out and goes on past a page', async () => {
				serve({ announced: null, listed: 20, missing: 2 });
				await open();
				await until(() => allTip() !== m.download_range_checking(), 'the check to be over');
				await pause(50);
				expect(allTip()).toBe(m.download_range_unchecked());
			});

			it('says it could not check a show whose list may go on', async () => {
				serve({ announced: null, listed: 12 });
				await open();
				await until(() => allTip() === m.download_range_unchecked(), 'the check to be over');
				await pause(50);
				expect(allTip()).toBe(m.download_range_unchecked());
			});

			it('offers no listed episode that has not aired', async () => {
				serve({ announced: null, listed: 8, aired: 6 });
				await open();
				await until(() => allCount() === '6', 'All 6');
				await pause(50);
				expect(allCount()).toBe('6');
			});

			it('offers no more than announced where more has aired and the list failed', async () => {
				serve({ announced: 5, listed: 5, aired: 9, list: async () => errorAnswer(502) });
				await open();
				await pause(100);
				expect(allCount()).toBe('5');
			});

			it.each([
				[12, 12, 13, 12],
				[5, 8, 10, 8]
			])(
				'with %d announced and %d listed, offers no more of the %d aired than %d',
				async (announced, listed, aired, offered) => {
					serve({ announced, listed, aired });
					await open();
					await pause(100);
					expect(allCount()).toBe(String(offered));
				}
			);

			it('offers a short season no further than Kitsu counts it, whose schedule says more aired', async () => {
				serve({ announced: 12, listed: 12, aired: 24 });
				await open();
				await until(() => allCount() !== '', 'a count under All');
				await pause(100);
				expect(allCount()).toBe('12');
				dialogButton(m.download_mode_all()).click();
				flushSync();
				dialogButton(m.download_button_confirm()).click();
				expect(downloadStore.items.at(-1)).toMatchObject({ episode: '1-12' });
			});

			it('offers no more than a whole list where more has aired', async () => {
				serve({ announced: null, listed: 8, aired: 10 });
				await open();
				await pause(100);
				expect(allCount()).toBe('8');
			});

			it('is checking while the list is read, then goes by it', async () => {
				let land!: () => void;
				const landed = new Promise<void>((r) => (land = r));
				serve({ announced: null, listed: 8, list: () => landed });
				await open();
				await pause(100);
				expect(allTip()).toBe(m.download_range_checking());
				land();
				await until(() => allCount() === '8', 'All 8');
			});

			it('is checking while the list is read, for a show nothing but what has aired counts', async () => {
				let land!: () => void;
				const landed = new Promise<void>((r) => (land = r));
				serve({ announced: null, listed: 8, aired: 10, list: () => landed });
				await open();
				await pause(100);
				expect(allTip()).toBe(m.download_range_checking());
				expect(allCount()).toBe('');
				land();
				await until(() => allCount() === '8', 'All 8');
				await pause(50);
				expect(allCount()).toBe('8');
			});

			it('says it could not check once the list failed too', async () => {
				let fail!: () => void;
				const failed = new Promise<void>((r) => (fail = r));
				serve({
					announced: null,
					listed: 8,
					list: async () => {
						await failed;
						return errorAnswer(502);
					}
				});
				await open();
				await pause(100);
				expect(allTip()).toBe(m.download_range_checking());
				fail();
				await until(() => allTip() !== m.download_range_checking(), 'the list to have failed');
				expect(allTip()).toBe(m.download_range_unchecked());
			});
		});

		it('offers as far as the episode playing, for a total and a list that stop short of it', async () => {
			serve({ announced: 5, listed: 8 });
			await openOnPlayer('15');
			await until(() => allCount() === '15', 'All 15');
		});

		it('takes no list for whole that stops short of an episode playing in the subtitles', async () => {
			serve({ announced: null, listed: 8, mode: 'dub' });
			await openOnPlayer('15', { audio: 'sub' });
			await until(() => allTip() !== m.download_range_checking(), 'the check to be over');
			await pause(50);
			expect(allTip()).toBe(m.download_range_unchecked());
		});

		it('goes by no episode playing in the subtitles for the dub it downloads', async () => {
			// The play fell back to the subtitles: the dub was not shown to
			// go as far as the episode on screen.
			serve({ announced: 12, listed: 12, mode: 'dub' });
			await openOnPlayer('15', { audio: 'sub' });
			await until(() => allCount() !== '', 'a count under All');
			await pause(50);
			expect(allCount()).toBe('12');
			dialogButton(m.download_mode_all()).click();
			flushSync();
			dialogButton(m.download_button_confirm()).click();
			expect(downloadStore.items.at(-1)).toMatchObject({ episode: '1-12', mode: 'dub' });
		});

		it.each([
			['10', 8],
			['15', 8],
			['15', 0]
		])('refuses no range of episode %s, playing, with %d listed', async (playing, listed) => {
			serve({ announced: null, listed });
			await openOnPlayer(playing);
			await until(() => allTip() === m.download_range_unchecked(), 'the check to be over');
			await pause(50);
			expect(allTip()).toBe(m.download_range_unchecked());
			dialogButton(m.download_mode_range()).click();
			const inputs = () => [...dialog()!.querySelectorAll<HTMLInputElement>('input.dl-input-num')];
			await until(() => inputs()[1]?.value === '10', 'the opening range');
			for (const el of inputs()) {
				el.value = playing;
				el.dispatchEvent(new Event('input', { bubbles: true }));
			}
			flushSync();
			expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
			expect(dialogButton(m.download_button_confirm()).disabled).toBe(false);
		});

		it('goes by the list in the player on a later page of its strip, and reads nothing for it', async () => {
			// Five to a page of the strip: episode 7 is on its second.
			const seen = serve({ announced: null, listed: 8 });
			await openOnPlayer('7');
			await until(() => allCount() === '8', 'All 8');
			expect(seen.listReads).toBe(1);
		});
	});
}

for (const on of [false, true]) {
	describe(`the download dialog after a check that counted, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		describe.each(pages)('on %s', (_page, open) => {
			it(`offers a season the check counts longer than Kitsu ${on ? "as far as the sources' count" : "as far as Kitsu's"}`, async () => {
				serve({ announced: 12, listed: 12, aired: 24, checked: { on, count: 24 } });
				await open();
				await until(() => allCount() !== '', 'a count under All');
				await pause(100);
				expect(allCount()).toBe(on ? '24' : '12');
			});

			it(`offers a season that ran long ${on ? "as far as the sources' count" : "as far as Kitsu's"}`, async () => {
				serve({ announced: 12, listed: 12, aired: 13, checked: { on, count: 13 } });
				await open();
				await until(() => allCount() !== '', 'a count under All');
				await pause(100);
				expect(allCount()).toBe(on ? '13' : '12');
				dialogButton(m.download_mode_range()).click();
				const inputs = () => [
					...dialog()!.querySelectorAll<HTMLInputElement>('input.dl-input-num')
				];
				await until(() => inputs()[1]?.value !== '', 'the opening range');
				for (const el of inputs()) {
					el.value = '13';
					el.dispatchEvent(new Event('input', { bubbles: true }));
				}
				flushSync();
				const confirm = () => dialogButton(m.download_button_confirm());
				await until(() => confirm().disabled === !on, 'the range to be judged');
				await pause(50);
				expect(confirm().disabled).toBe(!on);
				expect(dialog()!.querySelector('[role="alert"]') !== null).toBe(!on);
			});
		});

		it.each([13, 12])(
			'offers the episode playing in the player that the check counts, with %d aired',
			async (aired) => {
				serve({ announced: 12, listed: 12, aired, checked: { on, count: 13 } });
				await openOnPlayer('13');
				await until(() => allCount() !== '', 'a count under All');
				await pause(100);
				expect(allCount()).toBe('13');
			}
		);
	});
}
