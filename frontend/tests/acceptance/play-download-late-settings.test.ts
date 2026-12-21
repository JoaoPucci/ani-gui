// Acceptance: the player's download dialog when the Settings land after
// it opened.
//
// The player offers its download before the Settings are read, so a
// dialog opened early starts from what the page read by then: the
// subtitles, at the best quality. Once the Settings land the dialog
// follows them, as the show page's does: the audio and the quality are
// what they name, and the count it shows is that audio's. What the
// viewer chose stays: All, a range they typed, and the audio they chose
// for the show.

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
import { rememberAudio } from '../../src/lib/play/audio-choice';

import type {
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import type { OfferJoined, ShowOffer } from '../../src/lib/availability/offer';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import { availabilityAnswer } from '../answers';

const KITSU_ID = '7392';
const TITLE = 'Player Late Settings Show';
const SUB_COUNT = 24;
const DUB_COUNT = 12;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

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

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean) {
	factsSeen(`late-settings-${on}-before`);
	factsSeen(`late-settings-${on}`);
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

function answered(on: boolean, count: number, joined: OfferJoined[] = []) {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return HttpResponse.json<AvailabilityResponse | ShowOffer>(released);
	return HttpResponse.json<AvailabilityResponse | ShowOffer>({
		...released,
		known_upto: count,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: `r${count}`,
		joined
	});
}

/** The backend of a show Kitsu announces `announced` episodes of, whose
 *  subtitles hold `SUB_COUNT` and whose dub holds `DUB_COUNT`. The
 *  Settings, naming `late`, wait for `releaseSettings`, and the dub's
 *  check for `releaseDub`. */
function serve(
	on: boolean,
	late: Partial<Config>,
	{ announced = null, joined = [] }: { announced?: number | null; joined?: ('sub' | 'dub')[] } = {}
) {
	let releaseSettings!: () => void;
	const settingsHeld = new Promise<void>((r) => (releaseSettings = r));
	let releaseDub!: () => void;
	const dubHeld = new Promise<void>((r) => (releaseDub = r));
	const seen = { dubAsked: false, rangeAsked: 0 };
	const file: OfferJoined = { first: 1, last: 2, secs: 2868 };
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await settingsHeld;
			return HttpResponse.json<Config>({ ...appConfig(), ...late });
		}),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: announced,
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
			if (mode !== 'dub') return answered(on, SUB_COUNT, joined.includes('sub') ? [file] : []);
			seen.dubAsked = true;
			await dubHeld;
			return answered(on, DUB_COUNT, joined.includes('dub') ? [file] : []);
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			seen.rangeAsked += body.asks.filter((a) => 'download_max' in a).length;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { seen, releaseSettings, releaseDub };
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
const eyebrow = () => words(dialog()!.querySelector('.dl-eyebrow-value'));
const allCount = () => words(dialogButton(m.download_mode_all()).querySelector('.dl-mode-num'));
const input = (label: string) =>
	dialog()!.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
const from = () => input(m.download_range_from_aria_label());
const to = () => input(m.download_range_to_aria_label());
function press(label: string) {
	dialogButton(label).click();
	flushSync();
}
function typeInto(el: HTMLInputElement, value: string) {
	el.value = value;
	el.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

/** The player on `episode`, its download dialog open from "More
 *  actions". */
async function openDialog(episode = '3', extra: Record<string, string> = {}) {
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode, kind: 'mp4', ...extra });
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

/** The dialog open with the subtitles' count in. */
async function openDownload(episode = '3', extra: Record<string, string> = {}) {
	await openDialog(episode, extra);
	await until(() => allCount() === String(SUB_COUNT), "the subtitles' count");
}

/** Start download pressed, and what it started. */
function started() {
	const before = downloadStore.items.length;
	confirm().click();
	expect(downloadStore.items.length).toBe(before + 1);
	const { episode, mode, quality } = downloadStore.items.at(-1)!;
	return { episode, mode, quality };
}

for (const on of [false, true]) {
	describe(`the player's download dialog as the Settings land, with the switch ${on ? 'on' : 'off'}`, () => {
		beforeEach(() => switchState(on));

		it('downloads the episode playing in the audio and quality they name', async () => {
			const show = serve(on, { mode: 'dub', download_quality: '720' });
			await openDownload();
			show.releaseSettings();
			await until(() => show.seen.dubAsked, "the dub's check");
			await pause(50);
			// The episode playing waits on no count.
			expect(pressed(m.download_mode_this_episode())).toBe(true);
			expect(confirm().disabled).toBe(false);
			expect(started()).toEqual({ episode: '3', mode: 'dub', quality: '720' });
		});

		it('keeps All chosen when they name another quality', async () => {
			const show = serve(on, { download_quality: '720' });
			await openDownload();
			press(m.download_mode_all());
			show.releaseSettings();
			await pause(100);
			expect(pressed(m.download_mode_all())).toBe(true);
			expect(show.seen.dubAsked).toBe(false);
			expect(started()).toEqual({ episode: `1-${SUB_COUNT}`, mode: 'sub', quality: '720' });
		});

		it("keeps All chosen when they name the dub, and downloads the dub's count", async () => {
			const show = serve(on, { mode: 'dub' });
			await openDownload();
			press(m.download_mode_all());
			show.releaseSettings();
			await until(() => confirm().disabled, "the dub's check to be out");
			expect(eyebrow()).toBe(m.download_range_checking());
			show.releaseDub();
			await until(() => !confirm().disabled, 'Start download');
			expect(pressed(m.download_mode_all())).toBe(true);
			expect(allCount()).toBe(String(DUB_COUNT));
			expect(started()).toEqual({ episode: `1-${DUB_COUNT}`, mode: 'dub', quality: 'best' });
		});

		it("names no count while the dub's is checked, though the show announces one", async () => {
			// The announced count is no audio's: the dub can hold fewer.
			const show = serve(on, { mode: 'dub' }, { announced: SUB_COUNT });
			await openDownload();
			press(m.download_mode_all());
			show.releaseSettings();
			await until(() => show.seen.dubAsked, "the dub's check");
			await pause(50);
			expect(allCount()).toBe('');
			expect(eyebrow()).toBe(m.download_range_checking());
			expect(confirm().disabled).toBe(true);
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			show.releaseDub();
			await until(() => !confirm().disabled, 'Start download');
			expect(started()).toEqual({ episode: `1-${DUB_COUNT}`, mode: 'dub', quality: 'best' });
		});

		it("asks for Range's range afresh once the dub is checked", async () => {
			const show = serve(on, { mode: 'dub' });
			await openDownload();
			press(m.download_mode_range());
			await until(() => to().value === String(SUB_COUNT), 'the opening range');
			show.releaseSettings();
			await until(() => to().value === '', 'Range to let go of its range');
			expect(confirm().disabled).toBe(true);
			show.releaseDub();
			await until(() => to().value === String(DUB_COUNT), "the dub's range");
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(from().value).toBe('1');
			expect(started()).toEqual({ episode: `1-${DUB_COUNT}`, mode: 'dub', quality: 'best' });
		});

		it.each([
			['5', null],
			['20', DUB_COUNT]
		])('keeps a range typed to %s, refused only past the dub', async (last, refusedAt) => {
			const show = serve(on, { mode: 'dub', download_quality: '720' });
			await openDownload();
			press(m.download_mode_range());
			await until(() => to().value === String(SUB_COUNT), 'the opening range');
			typeInto(from(), '3');
			typeInto(to(), last);
			show.releaseSettings();
			await until(() => confirm().getAttribute('aria-busy') === 'true', "the dub's check");
			expect([from().value, to().value]).toEqual(['3', last]);
			show.releaseDub();
			await until(() => confirm().getAttribute('aria-busy') === null, 'the check to be in');
			expect(pressed(m.download_mode_range())).toBe(true);
			expect([from().value, to().value]).toEqual(['3', last]);
			const alert = dialog()!.querySelector('[role="alert"]');
			expect(alert && words(alert)).toBe(
				refusedAt === null ? null : m.download_range_error_end_over_max({ max: String(refusedAt) })
			);
			expect(confirm().disabled).toBe(refusedAt !== null);
			if (refusedAt === null)
				expect(started()).toEqual({ episode: `3-${last}`, mode: 'dub', quality: '720' });
		});

		it('keeps the audio the viewer chose for the show, and takes the quality', async () => {
			rememberAudio(KITSU_ID, 'sub');
			const show = serve(on, { mode: 'dub', download_quality: '720' });
			await openDownload();
			press(m.download_mode_all());
			show.releaseSettings();
			await pause(100);
			expect(show.seen.dubAsked).toBe(false);
			expect(started()).toEqual({ episode: `1-${SUB_COUNT}`, mode: 'sub', quality: '720' });
		});
	});
}

for (const on of [false, true]) {
	describe(`the player's download dialog while the first check is out, with the switch ${on ? 'on' : 'off'}`, () => {
		// The viewer chose the dub, of 12, for a show that announces 24. The
		// announced count is no audio's, so none is named until the dub's
		// check is in, and only the episode playing can be downloaded.
		async function openUnchecked() {
			rememberAudio(KITSU_ID, 'dub');
			const show = serve(on, {}, { announced: SUB_COUNT });
			show.releaseSettings();
			await openDialog();
			await until(() => show.seen.dubAsked, "the dub's check");
			return show;
		}

		it('names no count for All, then downloads as far as the dub goes', async () => {
			const show = await openUnchecked();
			expect(allCount()).toBe('');
			press(m.download_mode_all());
			expect(eyebrow()).toBe(m.download_range_checking());
			expect(words(dialog())).not.toContain(String(SUB_COUNT));
			expect(confirm().disabled).toBe(true);
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			show.releaseDub();
			await until(() => !confirm().disabled, 'Start download');
			expect(allCount()).toBe(String(DUB_COUNT));
			expect(started()).toEqual({ episode: `1-${DUB_COUNT}`, mode: 'dub', quality: 'best' });
		});

		it("offers no range and asks for none, then opens on the dub's", async () => {
			const show = await openUnchecked();
			press(m.download_mode_range());
			await pause(50);
			expect([from().value, to().value]).toEqual(['', '']);
			expect([from().disabled, to().disabled]).toEqual([true, true]);
			expect(dialog()!.querySelector('.dl-range-total')).toBeNull();
			expect(words(dialog()!.querySelector('[role="status"]'))).toBe(m.download_range_checking());
			expect(show.seen.rangeAsked).toBe(0);
			expect(confirm().getAttribute('aria-busy')).toBe('true');
			show.releaseDub();
			await until(() => to().value === String(DUB_COUNT), "the dub's range");
			expect(show.seen.rangeAsked).toBe(1);
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(started()).toEqual({ episode: `1-${DUB_COUNT}`, mode: 'dub', quality: 'best' });
		});

		it('downloads the episode playing at once', async () => {
			await openUnchecked();
			expect(pressed(m.download_mode_this_episode())).toBe(true);
			expect(confirm().disabled).toBe(false);
			expect(started()).toEqual({ episode: '3', mode: 'dub', quality: 'best' });
		});
	});
}

describe("the player's download dialog on a file that holds two episodes", () => {
	it('goes on naming the file playing once the Settings name the audio it plays in', async () => {
		// The video was opened in the show's audio, the dub, which the page
		// knows once its Settings land. What the dub's check says of its
		// files, or that it never says, takes nothing back.
		switchState(true);
		const show = serve(true, { mode: 'dub' });
		await openDownload('1', { covers: '2' });
		expect(eyebrow()).toBe(m.download_eyebrow_value_this_range({ range: '1–2' }));
		show.releaseSettings();
		await until(() => show.seen.dubAsked, "the dub's check");
		await pause(50);
		expect(eyebrow()).toBe(m.download_eyebrow_value_this_range({ range: '1–2' }));
		show.releaseDub();
		await until(() => allCount() === String(DUB_COUNT), "the dub's count");
		expect(eyebrow()).toBe(m.download_eyebrow_value_this_range({ range: '1–2' }));
	});

	it.each([
		['one episode', [] as 'dub'[], false],
		['the same two', ['dub'] as 'dub'[], true]
	])(
		"names the dub's file, which holds %s, for a video that fell back to the subtitles",
		async (_n, dub, two) => {
			// The address says the video plays in the subtitles, as a play of
			// an episode without the dub falls back to. The download asks for
			// the dub, whose file is another.
			switchState(true);
			const show = serve(true, { mode: 'dub' }, { joined: ['sub', ...dub] });
			await openDownload('1', { covers: '2', audio: 'sub' });
			expect(eyebrow()).toBe(m.download_eyebrow_value_this_range({ range: '1–2' }));
			show.releaseSettings();
			await until(() => show.seen.dubAsked, "the dub's check");
			// Nothing says yet what the dub's file holds.
			await until(() => eyebrow() === m.download_eyebrow_value_this({ episode: '1' }), 'episode 1');
			show.releaseDub();
			await until(() => allCount() === String(DUB_COUNT), "the dub's count");
			expect(eyebrow()).toBe(
				two
					? m.download_eyebrow_value_this_range({ range: '1–2' })
					: m.download_eyebrow_value_this({ episode: '1' })
			);
		}
	);
});
