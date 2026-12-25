// Acceptance: the download dialog when the check of the show's episodes
// never ends.
//
// The dialog says it is checking while the page's check of the show is
// out, and while a source is still being read behind its answer. That
// kept it checking for good when either never ended. The wait on both
// now ends at the bound the show page's Play waits by
// ($lib/availability/check-bound, a second here): the dialog then
// stands as after a failed check, and an answer that comes later is
// used all the same. On the show page and on the player.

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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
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
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '7393';
const TITLE = 'Never Checked Show';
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
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
});

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean) {
	factsSeen(`check-bound-${on}-before`);
	factsSeen(`check-bound-${on}`);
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

/** The backend of a show Kitsu names no count of, asked about its
 *  episodes through `check`. */
function serve(
	check: (mode: string | undefined) => Promise<ReturnType<typeof answered>>,
	settings: () => Promise<Config> = async () => appConfig()
) {
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => HttpResponse.json<Config>(await settings())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: null,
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
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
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
const total = () => words(dialog()!.querySelector('.dl-range-total'));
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
async function openOnPlayer() {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4' });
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

/** The dialog as after a failed check: it waits on nothing. */
function saysUnchecked() {
	expect(allTip()).toBe(m.download_range_unchecked());
	expect(words(dialog())).not.toContain(m.download_range_checking());
	expect(confirm().getAttribute('aria-busy')).toBeNull();
}

const pages = [
	['the show page', openOnShowPage],
	['the player', openOnPlayer]
] as const;

for (const on of [false, true]) {
	describe(`the download dialog whose check never answers, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it('stops checking on the player, and uses an answer that comes later', async () => {
			const check = held();
			serve(async () => {
				await check.landed;
				return answered(on, SUB_COUNT);
			});
			await openOnPlayer();
			dialogButton(m.download_mode_range()).click();
			await pause(50);
			// Range offers none while the check is out.
			expect(range()).toEqual(['', '']);
			expect(allTip()).toBe(m.download_range_checking());
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			await until(() => range().join('-') === '1-10', 'the wait to end', 3000);
			saysUnchecked();
			expect(total()).toContain(m.download_range_max_prefix({ max: 10 }));
			expect(confirm().disabled).toBe(false);
			check.land();
			await until(() => allTip() === null, 'All to be offered');
			expect(words(dialogButton(m.download_mode_all()))).toContain(String(SUB_COUNT));
			// Range, pressed and not typed in, takes the late count.
			await until(() => range().join('-') === `1-${SUB_COUNT}`, 'the range of the count');
			expect(pressed(m.download_mode_range())).toBe(true);
		});

		it.each(pages)(
			'stops checking the audio the Settings turned it to, on %s',
			async (_page, open) => {
				// The subtitles are counted. The Settings then name the dub,
				// whose check never answers.
				const settings = held();
				const dub = held();
				let dubAsked = false;
				serve(
					async (mode) => {
						if (mode !== 'dub') return answered(on, SUB_COUNT);
						dubAsked = true;
						await dub.landed;
						return answered(on, DUB_COUNT);
					},
					async () => {
						await settings.landed;
						return appConfig('dub');
					}
				);
				await open();
				await until(() => allTip() === null, 'All to be offered');
				if (!pressed(m.download_mode_range())) {
					dialogButton(m.download_mode_range()).click();
					await until(() => range().join('-') === `1-${SUB_COUNT}`, 'the opening range');
				}
				settings.land();
				await until(() => dubAsked && range().join('') === '', "the dub's check");
				expect(allTip()).toBe(m.download_range_checking());
				expect(confirm().getAttribute('aria-busy')).toBe('true');
				await until(() => range().join('-') === '1-10', 'the wait to end', 3000);
				saysUnchecked();
				expect(confirm().disabled).toBe(false);
				dub.land();
				await until(() => allTip() === null, 'All to be offered');
				expect(words(dialogButton(m.download_mode_all()))).toContain(String(DUB_COUNT));
				await until(() => range().join('-') === `1-${DUB_COUNT}`, 'the range of the count');
				expect(pressed(m.download_mode_range())).toBe(true);
			}
		);
	});
}

describe('the download dialog while a source is never done being read', () => {
	it.each(pages)('stops checking, and uses what it brings later, on %s', async (_page, open) => {
		// With the video sources on, the check can answer ahead of a source
		// still being read.
		switchState(true);
		const source = held();
		let checks = 0;
		serve(async () => {
			checks += 1;
			return checks === 1 ? answered(true, null, true) : answered(true, SUB_COUNT);
		});
		server.use(
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await source.landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		await open();
		await pause(100);
		expect(allTip()).toBe(m.download_range_checking());
		await until(() => allTip() !== m.download_range_checking(), 'the wait to end', 3000);
		saysUnchecked();
		expect(checks).toBe(1);
		source.land();
		await until(() => allTip() === null, 'All to be offered');
		expect(words(dialogButton(m.download_mode_all()))).toContain(String(SUB_COUNT));
	});
});

for (const on of [false, true]) {
	describe(`the download dialog whose check failed and whose list never answers, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it.each(pages)('stops checking, and uses a list that comes later, on %s', async (_p, open) => {
			const list = held();
			serve(async () => errorAnswer(503) as never);
			server.use(
				http.get(`${API_BASE}/api/kitsu/episodes/:id`, async () => {
					await list.landed;
					return HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(1).slice(0, 8));
				})
			);
			await open();
			await pause(100);
			expect(allTip()).toBe(m.download_range_checking());
			await until(() => allTip() !== m.download_range_checking(), 'the wait to end', 3000);
			saysUnchecked();
			list.land();
			await until(() => allTip() === null, 'All to be offered');
			expect(words(dialogButton(m.download_mode_all()))).toContain('8');
		});
	});
}

describe('the download dialog of a show the source has and does not count, whose list was not read', () => {
	it.each(pages)('says it could not check, on %s', async (_page, open) => {
		// Kitsu's list could count it. The show is not one whose episodes
		// cannot all be downloaded.
		serve(async () => answered(false, null));
		server.use(http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => new Promise<never>(() => {})));
		await open();
		await until(() => allTip() === m.download_range_checking(), 'the check');
		await until(() => allTip() !== m.download_range_checking(), 'the wait to end', 3000);
		saysUnchecked();
	});
});
