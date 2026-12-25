// Acceptance: the player's download dialog while the show's episodes are
// still being checked.
//
// The player offers its download before the check of the show's episodes
// is in, and that check is what brings the count of a show Kitsu names
// none for. Until then the dialog says it is checking: not that All is
// disabled for the show, nor that its count is unknown, nor that no more
// than ten episodes can be downloaded, each of which the check can take
// back. Downloading the episode playing waits on nothing. Range offers
// none until the check answers, as on the show page, and while a source is
// still being read behind that answer it offers up to ten.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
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

import PlayPage from '../../src/routes/play/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { factsSeen } from '../../src/lib/availability/steps-facts';
import { downloadStore } from '../../src/lib/download/store.svelte';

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

const KITSU_ID = '7391';
const TITLE = 'Player Uncounted Show';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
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

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean) {
	factsSeen(`count-awaited-${on}-before`);
	factsSeen(`count-awaited-${on}`);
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

/** The backend of a show Kitsu names no count of, whose check, held
 *  until `release`, brings `count`. With `lateDub` the Settings, held
 *  until `releaseSettings`, name the dub: the subtitles' check answers
 *  `subCount` at once, and the dub's is the one held. */
function serve(on: boolean, count: number | null, lateDub = false, subCount = count) {
	let releaseSettings!: () => void;
	const settingsHeld = new Promise<void>((r) => (releaseSettings = r));
	let release!: () => void;
	const held = new Promise<void>((r) => (release = r));
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			if (lateDub) await settingsHeld;
			return HttpResponse.json<Config>(appConfig(lateDub ? 'dub' : 'sub'));
		}),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: null,
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () => HttpResponse.json<KitsuEpisode[]>([])),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const { mode } = (await request.json()) as { mode?: string };
			if (!lateDub || mode === 'dub') await held;
			const answered = lateDub && mode !== 'dub' ? subCount : count;
			const released = availabilityAnswer({
				available: true,
				episode_count: answered,
				extra_episodes: [],
				episode_count_approximate: false
			});
			if (!on) return HttpResponse.json<AvailabilityResponse | ShowOffer>(released);
			return HttpResponse.json<AvailabilityResponse | ShowOffer>({
				...released,
				known_upto: answered ?? 0,
				also_playable: [],
				withheld: [],
				pending: false,
				revision: `r${answered}`
			});
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { release, releaseSettings };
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
const allTip = () => {
	const tip = dialog()?.querySelector('[role="tooltip"]');
	return tip ? words(tip) : null;
};
const input = (label: string) =>
	dialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const from = () => input(m.download_range_from_aria_label());
const to = () => input(m.download_range_to_aria_label());
function typeInto(el: HTMLInputElement, value: string) {
	el.value = value;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

/** The player on episode 3, its download dialog open from "More
 *  actions". */
async function openDownload() {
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

async function chooseRange() {
	dialogButton(m.download_mode_range()).click();
	flushSync();
	await until(() => to()?.value === '10', 'the opening range');
}

for (const on of [false, true]) {
	describe(`the player's download dialog while the show's check is out, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));
		it('says All is checking, and offers All once the check brings a count', async () => {
			const show = serve(on, 24);
			await openDownload();
			expect(allTip()).toBe(m.download_range_checking());
			// The episode playing waits on no count.
			expect(confirm().disabled).toBe(false);
			show.release();
			await until(() => allTip() === null, 'All to be offered');
			expect(words(dialogButton(m.download_mode_all()))).toContain('24');
		});

		it('says All is disabled for the show once the check is in without a count', async () => {
			const show = serve(on, null);
			await openDownload();
			expect(allTip()).toBe(m.download_range_checking());
			show.release();
			await until(() => allTip() !== m.download_range_checking(), 'the check to be in');
			expect(allTip()).toBe(m.download_disabled_all_tooltip());
		});

		it.each([
			['failed', () => errorAnswer(503)],
			[
				'came to no verdict',
				() =>
					HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: false, episode_count: null, unsettled: 'unanswered' })
					)
			]
		])('says All could not be checked once the check %s', async (_how, answer) => {
			serve(on, 24);
			let end!: () => void;
			const held = new Promise<void>((r) => (end = r));
			server.use(
				http.post(`${API_BASE}/api/availability`, async () => {
					await held;
					return answer();
				})
			);
			await openDownload();
			expect(allTip()).toBe(m.download_range_checking());
			end();
			await until(() => allTip() !== m.download_range_checking(), 'the check to be over');
			expect(allTip()).toBe(m.download_range_unchecked());
			expect(confirm().disabled).toBe(false);
		});

		it('offers no range while the check is out, and opens one once it is in', async () => {
			const show = serve(on, 24);
			await openDownload();
			dialogButton(m.download_mode_range()).click();
			flushSync();
			await pause(50);
			expect([from().value, to().value]).toEqual(['', '']);
			expect([from().disabled, to().disabled]).toEqual([true, true]);
			expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
			expect(words(dialog()!.querySelector('[role="status"]'))).toBe(m.download_range_checking());
			expect(confirm().disabled).toBe(true);
			expect(confirm().getAttribute('aria-busy')).toBe('true');

			show.release();
			await until(() => to().value === '24', 'the opening range');
			expect([from().disabled, to().disabled]).toEqual([false, false]);
			expect(confirm().disabled).toBe(false);
		});

		it('waits with All chosen, when the Settings landing late ask for another audio', async () => {
			const show = serve(on, 24, true);
			await openDownload();
			await until(() => allTip() === null, 'All to be offered');
			dialogButton(m.download_mode_all()).click();
			flushSync();
			expect(confirm().disabled).toBe(false);
			show.releaseSettings();
			// The subtitles' count is not the dub's: the dialog has none, and
			// names none rather than say the show has no count.
			await until(() => confirm().disabled, "the dub's check to be out");
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			expect(words(dialog()!.querySelector('.dl-eyebrow-value'))).toBe(m.download_range_checking());
			expect(words(dialog()!.querySelector('[role="status"]'))).toBe(m.download_range_checking());
			expect(words(dialog())).not.toContain(m.download_hint_all_unknown());
			show.release();
			await until(() => !confirm().disabled, 'Start download');
			expect(words(dialog()!.querySelector('.dl-eyebrow-value'))).toBe(
				m.download_eyebrow_value_all({ count: 24 })
			);
		});

		it('starts no download of All once the check is in without a count', async () => {
			// The dialog points to Range then. All has no last episode to
			// name, and sent the episodes up to the one playing.
			const show = serve(on, null, true, 24);
			await openDownload();
			await until(() => allTip() === null, 'All to be offered');
			dialogButton(m.download_mode_all()).click();
			flushSync();
			show.releaseSettings();
			await until(() => confirm().getAttribute('aria-busy') === 'true', "the dub's check");
			show.release();
			await until(() => words(dialog()).includes(m.download_hint_all_unknown()), 'the check');
			expect(confirm().disabled).toBe(true);
			expect(confirm().getAttribute('aria-busy')).toBeNull();
		});

		it('says how many it can take once the check is in without a count', async () => {
			const show = serve(on, null);
			await openDownload();
			show.release();
			await until(() => allTip() !== m.download_range_checking(), 'the check to be in');
			await chooseRange();
			typeInto(to(), '15');
			expect(words(dialog()!.querySelector('[role="alert"]'))).toBe(
				m.download_range_error_over_cap({ max: '10' })
			);
			expect(confirm().disabled).toBe(true);
		});
	});
}

describe("the player's download dialog while a source is still being read", () => {
	/** With the video sources on, the check can answer ahead of a source
	 *  still being read, and is read once more when that lands: without a
	 *  count at first, then with `count` once `land` is called. */
	function serveReading(count: number | null = 24) {
		switchState(true);
		serve(true, 24);
		let land!: () => void;
		const landed = new Promise<void>((r) => (land = r));
		let checks = 0;
		const offer = (count: number | null, pending: boolean): ShowOffer => ({
			available: true,
			episode_count: count,
			extra_episodes: [],
			known_upto: count ?? 0,
			also_playable: [],
			withheld: [],
			pending,
			revision: `r${count}`
		});
		server.use(
			http.post(`${API_BASE}/api/availability`, () => {
				checks += 1;
				return checks === 1
					? HttpResponse.json<ShowOffer>(offer(null, true), {
							headers: { 'x-ani-gui-refill': '62' }
						})
					: HttpResponse.json<ShowOffer>(offer(count, false));
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: 62, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		return { land, checks: () => checks };
	}

	it('says it is checking until that source is in', async () => {
		const show = serveReading();
		await openDownload();
		await pause(100);
		expect(show.checks()).toBe(1);
		expect(allTip()).toBe(m.download_range_checking());
		show.land();
		await until(() => allTip() === null, 'All to be offered');
		expect(words(dialogButton(m.download_mode_all()))).toContain('24');
	});

	it('takes a range within the first ten, and waits for the count with one past it', async () => {
		const show = serveReading();
		await openDownload();
		await chooseRange();
		// Neither "episode count unknown" nor "max 10".
		expect(words(dialog()!.querySelector('.dl-range-total'))).toBe(m.download_range_checking());
		expect(confirm().disabled).toBe(false);
		typeInto(from(), '3');
		typeInto(to(), '15');
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		expect(words(dialog()!.querySelector('[role="status"]'))).toBe(m.download_range_checking());
		expect(to().getAttribute('aria-invalid')).toBe('false');
		expect(confirm().disabled).toBe(true);
		expect(confirm().getAttribute('aria-busy')).toBe('true');

		show.land();
		await until(() => !confirm().disabled, 'Start download');
		expect([from().value, to().value]).toEqual(['3', '15']);
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		confirm().click();
		await until(() => downloadStore.items.length > 0, 'the download');
		expect(downloadStore.items.at(-1)!.episode).toBe('3-15');
	});

	it('refuses a range typed past ten once that source is in without a count', async () => {
		const show = serveReading(null);
		await openDownload();
		await chooseRange();
		typeInto(to(), '15');
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		show.land();
		await until(() => dialog()!.querySelector('[role="alert"]') !== null, 'the error');
		expect(words(dialog()!.querySelector('[role="alert"]'))).toBe(
			m.download_range_error_over_cap({ max: '10' })
		);
		expect(confirm().disabled).toBe(true);
	});
});

describe("the player's download dialog for a show whose first episode does not play", () => {
	it('offers as far as episodes play past the gap', async () => {
		// The sources' count stops before the gap, at 0 here, and names the
		// run that plays past it.
		switchState(true);
		serve(true, null);
		server.use(
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<ShowOffer>({
					available: true,
					episode_count: 0,
					extra_episodes: [],
					known_upto: 12,
					also_playable: [{ from: 2, to: 12 }],
					withheld: [{ from: 1, to: 1, reason: 'not_hosted_yet' }],
					pending: false,
					revision: 'gap'
				})
			)
		);
		await openDownload();
		await until(() => allTip() !== m.download_range_checking(), 'the check to be in');
		expect(allTip()).toBeNull();
		expect(words(dialogButton(m.download_mode_all()))).toContain('12');
		dialogButton(m.download_mode_range()).click();
		flushSync();
		await until(() => to()?.value === '12', 'the opening range');
		typeInto(from(), '3');
		typeInto(to(), '5');
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		expect(confirm().disabled).toBe(false);
	});
});
