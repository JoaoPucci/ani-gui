// Acceptance: the show page's download dialog when the page's Settings
// land late and turn the page to another audio.
//
// A show with no audio of its own is checked in the subtitles until the
// Settings are read. A dialog opened before that is told of the check
// the new audio sends. For a long show Kitsu names no episode count of,
// whose list goes past the page's grid, only that check can say whether
// All is offered: until it is in, All says
// the dialog is checking, not that it is disabled for the show, and
// Range asks the backend for no opening range, since none asked then
// would be written. Once the check is in, Range asks once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, tick, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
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

import DetailPage from '../../src/routes/anime/[id]/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode
} from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
import type { RefillEnded } from '../../src/lib/refill/refill-waiter';
import type { ShowOffer } from '../../src/lib/availability/offer';
import { availabilityAnswer, errorAnswer } from '../answers';

const KITSU_ID = '87';
const TITLE = 'Uncounted Show';
const SUB_COUNT = 90;
const TICKET = 61;
/** Kitsu's own pages of episodes, each one full: the list goes on. */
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
	setUrl(`/anime/${KITSU_ID}`);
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
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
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
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}
// The reads of Kitsu's list a case holds, let go once it ends.
const heldLists: (() => void)[] = [];
afterEach(() => heldLists.splice(0).forEach((end) => end()));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** What a source answers in one audio, `count` null when it carries the
 *  show and cannot say how many episodes. */
function answered(on: boolean, count: number | null): AvailabilityResponse | ShowOffer {
	const released = availabilityAnswer({
		available: true,
		episode_count: count,
		extra_episodes: [],
		episode_count_approximate: false
	});
	if (!on) return released;
	return {
		...released,
		known_upto: count ?? 0,
		also_playable: [],
		withheld: [],
		pending: false,
		revision: `r${count}`
	};
}

/** Page `n` of the episodes Kitsu lists. */
function kitsuEpisodes(n: number): KitsuEpisode[] {
	return Array.from({ length: KITSU_PAGE }, (_, i) => {
		const number = (n - 1) * KITSU_PAGE + i + 1;
		return {
			id: `ep-${number}`,
			number,
			relative_number: number,
			canonical_title: `Episode ${number}`,
			synopsis: null,
			thumbnail: null,
			length: 24,
			airdate: '2019-01-01',
			season_number: null
		};
	});
}

/** The backend of a show Kitsu lists full pages of episodes of and
 *  announces `announced` of (null when it names no count),
 *  or lists none of with `listed` false, whose subtitles hold `SUB_COUNT` episodes and whose dub holds
 *  `dubCount`. The Settings, saying dub, wait for `releaseSettings`, and
 *  the dub's check for `releaseDub`. Counts the opening ranges asked. */
function serve(
	on: boolean,
	dubCount: number | null,
	{ announced = null, listed = true }: { announced?: number | null; listed?: boolean } = {}
) {
	let releaseSettings!: () => void;
	const settingsHeld = new Promise<void>((r) => (releaseSettings = r));
	let releaseDub!: () => void;
	const dubHeld = new Promise<void>((r) => (releaseDub = r));
	const seen = { ranges: 0, dubAsked: false };
	server.use(
		http.get(`${API_BASE}/api/settings`, async () => {
			await settingsHeld;
			return HttpResponse.json<Config>(appConfig('dub'));
		}),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, 12),
				episode_count: announced,
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, ({ request }) =>
			HttpResponse.json<KitsuEpisode[]>(
				listed ? kitsuEpisodes(Number(new URL(request.url).searchParams.get('page') ?? '1')) : []
			)
		),
		http.get(`${API_BASE}/api/history/by-kitsu/:id`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.post(`${API_BASE}/api/availability`, async ({ request }) => {
			const body = (await request.json()) as { mode?: string };
			if (body.mode !== 'dub')
				return HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(on, SUB_COUNT));
			seen.dubAsked = true;
			await dubHeld;
			return HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(on, dubCount));
		}),
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			if (body.asks.some((ask) => 'download_max' in ask)) seen.ranges += 1;
			return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
		}),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { seen, releaseSettings, releaseDub };
}

const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();
const downloadButton = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.btn-outline')).find((b) =>
		words(b).includes(m.detail_download_button())
	) ?? null;
const dialog = () => target.querySelector<HTMLElement>('[role="dialog"]');
const dialogButton = (label: string) =>
	Array.from(dialog()?.querySelectorAll<HTMLButtonElement>('button') ?? []).find((b) =>
		words(b).includes(label)
	) ?? null;
const pressed = (label: string) => dialogButton(label)?.getAttribute('aria-pressed') === 'true';
const allTip = () => {
	const tip = dialog()?.querySelector('[role="tooltip"]');
	return tip ? words(tip) : null;
};
const input = (label: string) =>
	dialog()?.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`) ?? null;
const range = () => [
	input(m.download_range_from_aria_label())?.value,
	input(m.download_range_to_aria_label())?.value
];

/** The page of a show nothing has counted yet, its dialog open. */
async function openUncounted() {
	app = mount(DetailPage, { target });
	await until(() => downloadButton()?.disabled === false, 'Download offered');
	downloadButton()!.click();
	await until(() => range().join('-') === '1-10', 'the opening range');
}

/** What the dialog says while a count may still come: it is checking,
 *  and nothing it holds waits on that. */
function saysChecking() {
	expect(allTip()).toBe(m.download_range_checking());
	expect(words(dialog()!.querySelector('.dl-range-total'))).toBe(m.download_range_checking());
	expect(dialogButton(m.download_button_confirm())!.disabled).toBe(false);
}

/** The viewer types a range. */
function typeRange(first: string, last: string) {
	for (const [label, value] of [
		[m.download_range_from_aria_label(), first],
		[m.download_range_to_aria_label(), last]
	]) {
		input(label)!.value = value;
		input(label)!.dispatchEvent(new Event('input', { bubbles: true }));
	}
}

/** The dialog opened on the subtitles' count, then the Settings landing
 *  and the dub's check going out. */
async function openThenTurn(show: ReturnType<typeof serve>) {
	app = mount(DetailPage, { target });
	await until(() => downloadButton()?.disabled === false, 'Download offered');
	downloadButton()!.click();
	await tick();
	await until(() => pressed(m.download_mode_all()), 'the dialog on All');
	expect(allTip()).toBeNull();
	show.releaseSettings();
	await until(() => show.seen.dubAsked, "the dub's check");
	await pause(50);
}

describe("the show page's download dialog, with the count still to come", () => {
	it.each([
		['off', false],
		['on', true]
	])("says it is checking while Kitsu's list is out, with the switch %s", async (_name, on) => {
		// The source's check is in, without a count: the list can still
		// bring one.
		switchState(on, 'list-out');
		serve(on, null);
		let releaseList!: () => void;
		const listHeld = new Promise<void>((r) => (releaseList = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(on, null))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
				await listHeld;
				const first = (new URL(request.url).searchParams.get('page') ?? '1') === '1';
				return HttpResponse.json<KitsuEpisode[]>(first ? kitsuEpisodes(1).slice(0, 8) : []);
			})
		);
		await openUncounted();
		saysChecking();
		releaseList();
		await until(() => allTip() === null, 'All to be offered');
		expect(words(dialogButton(m.download_mode_all()))).toContain('8');
	});

	it("says it is checking while Kitsu's list is read again after it failed", async () => {
		serve(false, null);
		let reads = 0;
		let releaseList!: () => void;
		const listHeld = new Promise<void>((r) => (releaseList = r));
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(false, null))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async () => {
				reads += 1;
				if (reads === 1) return errorAnswer(502);
				await listHeld;
				return HttpResponse.json<KitsuEpisode[]>(reads === 2 ? kitsuEpisodes(1).slice(0, 8) : []);
			})
		);
		app = mount(DetailPage, { target });
		const again = () =>
			Array.from(target.querySelectorAll<HTMLButtonElement>('button')).find((b) =>
				words(b).includes(m.detail_episodes_retry())
			) ?? null;
		await until(() => again() !== null, "the list's Try again");
		again()!.click();
		await until(() => reads === 2, 'the list asked again');
		await until(() => downloadButton()?.disabled === false, 'Download offered');
		downloadButton()!.click();
		await until(() => range().join('-') === '1-10', 'the opening range');
		saysChecking();
		releaseList();
		await until(() => allTip() === null, 'All to be offered');
	});

	it("refuses a range past the source's count while Kitsu's list is out", async () => {
		// The source is all in: Kitsu's list can only lower its count.
		serve(false, 24);
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(false, 24))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async () => {
				await new Promise<void>((r) => heldLists.push(r));
				return HttpResponse.json<KitsuEpisode[]>([]);
			})
		);
		app = mount(DetailPage, { target });
		await until(() => downloadButton()?.disabled === false, 'Download offered');
		downloadButton()!.click();
		await until(() => dialogButton(m.download_mode_range()) !== null, 'the dialog');
		dialogButton(m.download_mode_range())!.click();
		await until(() => range().join('-') === '1-24', 'the opening range');
		typeRange('1', '30');
		await pause(50);
		expect(words(dialog()!.querySelector('[role="alert"]'))).toBe(
			m.download_range_error_end_over_max({ max: '24' })
		);
		expect(dialogButton(m.download_button_confirm())!.getAttribute('aria-busy')).toBeNull();
	});

	it('names a show without a count as one while the grid turns to another page', async () => {
		// The list's first page is in and full, so no page of it counts the
		// show.
		serve(false, null);
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.post(`${API_BASE}/api/availability`, () =>
				HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(false, null))
			),
			http.get(`${API_BASE}/api/kitsu/episodes/:id`, async ({ request }) => {
				const p = Number(new URL(request.url).searchParams.get('page') ?? '1');
				if (p > 1) await new Promise<void>((r) => heldLists.push(r));
				return HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(p));
			})
		);
		app = mount(DetailPage, { target });
		await until(() => downloadButton()?.disabled === false, 'Download offered');
		const next = () =>
			target.querySelector<HTMLButtonElement>(
				`button[aria-label="${m.detail_episodes_pager_next_aria_label()}"]`
			);
		await until(() => next()?.disabled === false, "the grid's next page");
		// The address the press goes to, which turns the grid.
		next()!.click();
		setUrl(`/anime/${KITSU_ID}`, { page: '2' });
		await pause(20);
		expect(next()!.disabled).toBe(true);
		downloadButton()!.click();
		await until(() => range().join('-') === '1-10', 'the opening range');
		expect(allTip()).toBe(m.download_disabled_all_tooltip());
	});

	it.each([
		['a count', 70],
		['none', null]
	])(
		'says it is checking while a source is still being read, which brings %s',
		async (_name, count) => {
			// With the video sources on, the check can answer ahead of a source
			// still being read, and is read once more when that lands.
			switchState(true, `source-out-${count}`);
			serve(true, null);
			let land!: () => void;
			const landed = new Promise<void>((r) => (land = r));
			let checks = 0;
			server.use(
				http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
				http.post(`${API_BASE}/api/availability`, () => {
					checks += 1;
					return checks === 1
						? HttpResponse.json<AvailabilityResponse | ShowOffer>(
								{ ...answered(true, null), pending: true },
								{ headers: { 'x-ani-gui-refill': String(TICKET) } }
							)
						: HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(true, count));
				}),
				http.post(`${API_BASE}/api/refills/wait`, async () => {
					await landed;
					return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
				}),
				http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
			);
			await openUncounted();
			await pause(50);
			saysChecking();
			land();
			await until(() => allTip() !== m.download_range_checking(), 'the source to be read');
			expect(allTip()).toBe(count === null ? m.download_disabled_all_tooltip() : null);
		}
	);
});

describe("the show page's download dialog, with a count that can still grow", () => {
	it('waits with a range past it, then takes the range', async () => {
		// The source read first holds 40; the one still being read, 60.
		switchState(true, 'count-grows');
		serve(true, null);
		let land!: () => void;
		const landed = new Promise<void>((r) => (land = r));
		let checks = 0;
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
			http.post(`${API_BASE}/api/availability`, () => {
				checks += 1;
				return checks === 1
					? HttpResponse.json<AvailabilityResponse | ShowOffer>(
							{ ...answered(true, 40), pending: true },
							{ headers: { 'x-ani-gui-refill': String(TICKET) } }
						)
					: HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(true, 60));
			}),
			http.post(`${API_BASE}/api/refills/wait`, async () => {
				await landed;
				return HttpResponse.json<RefillEnded[]>([{ ticket: TICKET, landed: true }]);
			}),
			http.post(`${API_BASE}/api/refills/release`, () => new HttpResponse(null, { status: 204 }))
		);
		app = mount(DetailPage, { target });
		await until(() => downloadButton()?.disabled === false, 'Download offered');
		downloadButton()!.click();
		await until(() => dialogButton(m.download_mode_range()) !== null, 'the dialog');
		dialogButton(m.download_mode_range())!.click();
		await until(() => range().join('-') === '1-40', 'the opening range');
		typeRange('30', '50');
		await pause(50);
		expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
		expect(dialogButton(m.download_button_confirm())!.getAttribute('aria-busy')).toBe('true');
		land();
		await until(() => !dialogButton(m.download_button_confirm())!.disabled, 'Start download');
		expect(range()).toEqual(['30', '50']);
	});
});

/** The two ways a check says nothing of a show: it failed, or it was
 *  answered with no verdict. */
const saidNothing: [string, () => HttpResponse<AvailabilityResponse> | HttpResponse<never>][] = [
	['failed', () => errorAnswer(503)],
	[
		'came to no verdict',
		() =>
			HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({ available: false, episode_count: null, unsettled: 'unanswered' })
			)
	]
];

for (const on of [false, true]) {
	describe(`the show page's download dialog, whose check said nothing, with the switch ${on ? 'on' : 'off'}`, () => {
		it.each(saidNothing)('says All could not be checked once the check %s', async (how, answer) => {
			// The check that would count the show did not, so the dialog does
			// not say All is off for the show.
			switchState(on, `said-nothing-${how}`);
			serve(on, null);
			server.use(
				http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
				http.post(`${API_BASE}/api/availability`, () => answer())
			);
			await openUncounted();
			await until(() => allTip() !== m.download_range_checking(), 'the check to be over');
			expect(allTip()).toBe(m.download_range_unchecked());
			// The first ten can still be asked for.
			expect(dialogButton(m.download_button_confirm())!.disabled).toBe(false);
		});

		it('says so once the check of the audio the Settings name failed', async () => {
			// The subtitles were counted; the dub could not be.
			switchState(on, 'recheck-failed');
			const show = serve(on, null);
			let failDub!: () => void;
			const dubFails = new Promise<void>((r) => (failDub = r));
			server.use(
				http.post(`${API_BASE}/api/availability`, async ({ request }) => {
					const body = (await request.json()) as { mode?: string };
					if (body.mode !== 'dub')
						return HttpResponse.json<AvailabilityResponse | ShowOffer>(answered(on, SUB_COUNT));
					show.seen.dubAsked = true;
					await dubFails;
					return errorAnswer(503);
				})
			);
			await openThenTurn(show);
			expect(allTip()).toBe(m.download_range_checking());
			failDub();
			await until(() => range().join('-') === '1-10', 'the opening range');
			expect(allTip()).toBe(m.download_range_unchecked());
		});
	});
}

for (const on of [false, true]) {
	describe(`the show page's download dialog, checked again, with the switch ${on ? 'on' : 'off'}`, () => {
		it('says All is checking and asks for one range, once the check is in without a count', async () => {
			switchState(on, 'recheck-uncounted');
			const show = serve(on, null);
			await openThenTurn(show);
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(allTip()).toBe(m.download_range_checking());
			expect(range()).toEqual(['', '']);
			expect(show.seen.ranges).toBe(0);

			show.releaseDub();
			await until(() => range().join('-') === '1-10', 'the opening range');
			await pause(50);
			expect(show.seen.ranges).toBe(1);
			expect(allTip()).toBe(m.download_disabled_all_tooltip());
			expect(dialogButton(m.download_button_confirm())!.disabled).toBe(false);
		});

		it('asks for one range, once the check is in, for a viewer who chose Range meanwhile', async () => {
			// The announced count keeps All on while the check is out, and
			// the check brings the same count: the dialog stays in the Range
			// the viewer chose.
			switchState(on, 'recheck-chosen');
			const show = serve(on, 120, { announced: 120 });
			await openThenTurn(show);
			dialogButton(m.download_mode_range())!.click();
			await pause(50);
			expect(words(dialog())).toContain(m.download_range_checking());
			expect(range()).toEqual(['', '']);
			expect(show.seen.ranges).toBe(0);

			show.releaseDub();
			await until(() => range().join('-') === '1-120', 'the opening range');
			await pause(50);
			expect(show.seen.ranges).toBe(1);
		});

		it.each([
			['no count', null],
			['another count', 120]
		])(
			'stays in the Range the viewer pressed, on the count of the dub, for a show announced with %s',
			async (_what, announced) => {
				switchState(on, `recheck-pressed-${announced}`);
				const show = serve(on, 70, { announced });
				app = mount(DetailPage, { target });
				await until(() => downloadButton()?.disabled === false, 'Download offered');
				downloadButton()!.click();
				await until(() => pressed(m.download_mode_all()), 'the dialog on All');
				dialogButton(m.download_mode_range())!.click();
				await until(() => range().join('-') === '1-90', 'the opening range');
				show.releaseSettings();
				await until(() => show.seen.dubAsked, "the dub's check");
				await until(() => range().join('') === '', 'Range to let go of its range');
				expect(pressed(m.download_mode_range())).toBe(true);
				expect(dialogButton(m.download_button_confirm())!.disabled).toBe(true);
				show.releaseDub();
				await until(() => range().join('-') === '1-70', "the dub's range");
				expect(pressed(m.download_mode_range())).toBe(true);
				expect(dialogButton(m.download_button_confirm())!.disabled).toBe(false);
				await pause(50);
				expect(show.seen.ranges).toBe(2);
			}
		);

		it('offers the first ten of a show nothing counts and Kitsu lists no episodes of', async () => {
			switchState(on, 'recheck-unlisted');
			const show = serve(on, null, { listed: false });
			await openThenTurn(show);
			show.releaseDub();
			await until(() => range().join('-') === '1-10', 'the opening range');
			expect(words(dialog()!.querySelector('.dl-range-total'))).toContain(
				m.download_range_max_prefix({ max: 10 })
			);
			expect(dialog()!.querySelector('[role="alert"]')).toBeNull();
			expect(dialogButton(m.download_button_confirm())!.disabled).toBe(false);
		});

		it.each([
			['stays in Range with it when the dub holds it', 70, null],
			['is refused in Range when the dub ends before it', 40, 40]
		])('keeps the range the viewer typed: it %s', async (_what, dub, refusedAt) => {
			// The subtitles' 90 episodes held the range. The Settings then
			// turn the page to the dub, whose check decides.
			switchState(on, `recheck-typed-${dub}`);
			const show = serve(on, dub);
			app = mount(DetailPage, { target });
			await until(() => downloadButton()?.disabled === false, 'Download offered');
			downloadButton()!.click();
			await until(() => pressed(m.download_mode_all()), 'the dialog on All');
			dialogButton(m.download_mode_range())!.click();
			await until(() => range().join('-') === '1-90', 'the opening range');
			typeRange('30', '50');
			show.releaseSettings();
			await until(() => show.seen.dubAsked, "the dub's check");
			await pause(50);
			const start = () => dialogButton(m.download_button_confirm())!;
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(range()).toEqual(['30', '50']);
			expect(start().getAttribute('aria-busy')).toBe('true');

			show.releaseDub();
			await until(() => start().getAttribute('aria-busy') === null, "the dub's check to be in");
			await pause(50);
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(range()).toEqual(['30', '50']);
			expect(start().disabled).toBe(refusedAt !== null);
			const alert = dialog()!.querySelector('[role="alert"]');
			expect(alert && words(alert)).toBe(
				refusedAt === null ? null : m.download_range_error_end_over_max({ max: String(refusedAt) })
			);
			expect(show.seen.ranges).toBe(1);
		});

		it('asks for no range when the check brings a count', async () => {
			switchState(on, 'recheck-counted');
			const show = serve(on, 70);
			await openThenTurn(show);
			expect(pressed(m.download_mode_range())).toBe(true);
			expect(allTip()).toBe(m.download_range_checking());
			show.releaseDub();
			await until(() => pressed(m.download_mode_all()), 'the dialog on All');
			await pause(50);
			expect(allTip()).toBeNull();
			expect(show.seen.ranges).toBe(0);
		});
	});
}
