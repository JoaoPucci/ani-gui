// Acceptance: a download names the version remembered for the show,
// from either page that offers one, and names none when nothing is
// remembered.
//
// The choice is made on the detail page and kept in local storage per
// Kitsu id. The detail page's Download action and the play page's
// "More actions" entry both open the confirm dialog, and confirming
// opens the download stream: its query is what the backend resolves,
// so a download without the version would save the other copy of a
// show listed twice. A range is resolved from that same query, which
// is why the dialog's All and Range paths are covered as well as a
// single episode.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE, server } from './setup';
import { page, setParams, setUrl } from './page-state.svelte';
import { appConfig, kitsuRef } from './home-handlers';
import { m } from '../../src/lib/paraglide/messages';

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
import { __resetApiBaseForTests, type VersionInfo } from '../../src/lib/api';
import { applyChoice } from '../../src/lib/versions/version-choice';
import { rememberCaption } from '../../src/lib/play/caption-choice';
import { rememberAudio } from '../../src/lib/play/audio-choice';
import { downloadStore } from '../../src/lib/download/store.svelte';

import type {
	AiringStatus,
	AvailabilityResponse,
	Config,
	HistoryRowByKitsu,
	KitsuAnimeRef,
	KitsuEpisode,
	SkipInterval
} from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
const KITSU_ID = '7154';
const TITLE = "JoJo's Bizarre Adventure";
const EPISODES = 26;

const TWO_VERSIONS: VersionInfo[] = [
	{ kind: 'uncensored', show_key: 'listing:jojos-bizarre-adventure-uncensored-1' },
	{ kind: 'standard', show_key: 'listing:jojos-bizarre-adventure-2' }
];

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {
		this.closed = true;
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	window.localStorage.clear();
	setParams({ id: KITSU_ID });
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	// Each case's download stays open — nothing ends its stream — and
	// holds a slot in the download queue, which outlives the case. Left
	// running, a later case's download would wait as queued behind the
	// earlier cases' instead of opening its stream.
	for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
	await new Promise((r) => setTimeout(r, 0));
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${document.body.textContent}`);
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

/** Every request either page makes for the show. */
function useShowHandlers() {
	let probes = 0;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(appConfig())),
		http.get(`${API_BASE}/api/kitsu/anime/${KITSU_ID}`, () =>
			HttpResponse.json<KitsuAnimeRef>({
				...kitsuRef(KITSU_ID, TITLE, EPISODES),
				status: 'finished'
			})
		),
		http.get(`${API_BASE}/api/kitsu/airing/${KITSU_ID}`, () =>
			HttpResponse.json<AiringStatus>({
				aired: EPISODES,
				next_episode: null,
				next_airing_at: null,
				upcoming: []
			})
		),
		http.get(`${API_BASE}/api/kitsu/episodes/:id`, () =>
			HttpResponse.json<KitsuEpisode[]>(kitsuEpisodes(EPISODES))
		),
		http.post(`${API_BASE}/api/kitsu/search`, () => HttpResponse.json<KitsuAnimeRef[]>([])),
		http.get(`${API_BASE}/api/history/by-kitsu/${KITSU_ID}`, () =>
			HttpResponse.json<HistoryRowByKitsu | null>(null)
		),
		http.post(`${API_BASE}/api/availability`, () => {
			probes += 1;
			return HttpResponse.json<AvailabilityResponse>(
				availabilityAnswer({
					available: true,
					episode_count: EPISODES,
					extra_episodes: [],
					episode_count_approximate: false,
					versions: TWO_VERSIONS
				})
			);
		}),
		http.post(`${API_BASE}/api/play/mark-watched`, () => new HttpResponse(null, { status: 204 })),
		http.get(`${API_BASE}/api/aniskip/:id/:episode`, () => HttpResponse.json<SkipInterval[]>([])),
		http.get(`${API_BASE}/api/download/default-dir`, () => HttpResponse.json<string | null>('/dl'))
	);
	return { probes: () => probes };
}

/** The download streams confirming opened — not the page's resolves. */
const downloads = () =>
	FakeEventSource.instances
		.map((es) => new URL(es.url))
		.filter((u) => u.pathname === '/api/download/stream');

const dialog = () =>
	document.querySelector(
		'[role="dialog"][aria-labelledby="dl-confirm-title"]'
	) as HTMLElement | null;

/** A button in the confirm dialog, found by what it says. */
const dialogButton = (label: string) =>
	(Array.from(dialog()?.querySelectorAll('button') ?? []).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined) ?? null;

const dialogInput = (ariaLabel: string) =>
	dialog()?.querySelector(`input[aria-label="${ariaLabel}"]`) as HTMLInputElement | null;

function typeInto(input: HTMLInputElement, value: string) {
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
	flushSync();
}

/** Confirm the open dialog and return the download it opened. */
async function confirmDownload() {
	const before = downloads().length;
	await until(() => {
		const confirm = dialogButton(m.download_button_confirm());
		return confirm !== null && !confirm.disabled;
	}, 'the confirm button to enable');
	dialogButton(m.download_button_confirm())!.click();
	await until(() => downloads().length > before, 'the download stream');
	return downloads()[downloads().length - 1];
}

// ---------------------------------------------------------------- detail

/** The detail page's version control, found by its accessible name. */
const versionGroup = () =>
	target.querySelector(
		`[role="radiogroup"][aria-label="${m.detail_version_group_aria_label()}"]`
	) as HTMLElement | null;

const detailDownloadButton = () =>
	(Array.from(target.querySelectorAll('button')).find((b) =>
		(b.textContent ?? '').includes(m.detail_download_button())
	) as HTMLButtonElement | undefined) ?? null;

/** Mount the detail page and open the download dialog once the
 *  availability answer has set the range cap. */
async function openDetailDownload() {
	const h = useShowHandlers();
	app = mount(DetailPage, { target });
	await until(() => h.probes() > 0, 'the page-load availability lookup');
	await until(() => {
		const b = detailDownloadButton();
		return b !== null && !b.disabled;
	}, 'the Download action to enable');
	// The answer lands after the request; the cap it sets is read when
	// the dialog opens. The version choice it names shows it applied.
	await until(() => versionGroup() !== null, 'the availability answer to be applied');
	detailDownloadButton()!.click();
	await until(() => dialog() !== null, 'the download dialog');
}

async function chooseRange(from: string, to: string) {
	dialogButton(m.download_mode_range())!.click();
	flushSync();
	await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
	typeInto(dialogInput(m.download_range_from_aria_label())!, from);
	typeInto(dialogInput(m.download_range_to_aria_label())!, to);
}

/** The opening ranges the dialog asks for, each answered when the
 *  case says, with what the case says. */
function holdOpeningRanges() {
	const asked: ((range: { from: number; to: number }) => void)[] = [];
	server.use(
		http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
			const body = (await request.json()) as StepsAsks;
			const answer = fakeSteps(body.asks);
			if (!body.asks.some((ask) => 'download_max' in ask)) {
				return HttpResponse.json<{ steps: Steps[] }>({ steps: answer });
			}
			const range = await new Promise<{ from: number; to: number }>((r) => asked.push(r));
			return HttpResponse.json<{ steps: Steps[] }>({
				steps: answer.map((steps) => ({ ...steps, download: range }))
			});
		})
	);
	return asked;
}

const rangeInputs = () => [
	dialogInput(m.download_range_from_aria_label())?.value,
	dialogInput(m.download_range_to_aria_label())?.value
];

describe('detail route — the range a download opens on', () => {
	it('keeps a range typed before the opening range lands', async () => {
		const asked = holdOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		// The ask is out before the viewer types, and the backend answers
		// it after the typing: an answer the dialog no longer takes.
		await until(() => asked.length === 1, 'the opening range to be asked');
		await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
		typeInto(dialogInput(m.download_range_from_aria_label())!, '2');
		typeInto(dialogInput(m.download_range_to_aria_label())!, '5');
		asked[0]({ from: 1, to: EPISODES });
		await new Promise((r) => setTimeout(r, 50));
		flushSync();
		expect(rangeInputs()).toEqual(['2', '5']);
		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('2-5');
	});

	it.each([
		['From', [m.download_range_from_aria_label()], ['1', '']],
		['To', [m.download_range_to_aria_label()], ['', '1']],
		[
			'From and To',
			[m.download_range_from_aria_label(), m.download_range_to_aria_label()],
			['1', '1']
		]
	])('keeps %s typed before the opening range lands', async (_typed, labels, kept) => {
		// While the opening range is out the inputs hold nothing, and what
		// the viewer types is theirs: the answer is not written over it,
		// not even into an input they left empty.
		const asked = holdOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
		await until(() => asked.length === 1, 'the opening range to be asked');
		expect(rangeInputs()).toEqual(['', '']);
		for (const label of labels) typeInto(dialogInput(label)!, '1');
		asked[0]({ from: 1, to: EPISODES });
		await new Promise((r) => setTimeout(r, 50));
		flushSync();
		expect(rangeInputs()).toEqual(kept);
		if (kept.includes('')) {
			// One input left empty: the range is not whole, and says so. It
			// names no range anywhere meanwhile: not "1–0" in the eyebrow,
			// nor a count of episodes in the hint.
			expect(dialogButton(m.download_button_confirm())!.disabled).toBe(true);
			expect(dialog()!.textContent).toContain(m.download_range_error_not_a_number());
			const eyebrow = dialog()!.querySelector('.dl-eyebrow-value')?.textContent?.trim();
			expect(eyebrow).toBe(m.download_mode_range());
			for (const count of [0, 1, 2])
				expect(dialog()!.textContent).not.toContain(m.download_hint_range({ count }));
			return;
		}
		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('1');
	});

	it('takes no opening range asked for before the dialog was closed and opened again', async () => {
		const asked = holdOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => asked.length === 1, 'the first opening range to be asked');
		dialogButton(m.download_button_cancel())!.click();
		flushSync();
		await until(() => dialog() === null, 'the dialog to close');
		detailDownloadButton()!.click();
		await until(() => dialog() !== null, 'the dialog again');
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => asked.length === 2, 'the second opening range to be asked');
		const opened = rangeInputs();
		// The first dialog's answer lands now: it is for a dialog that has
		// gone, and this one keeps what it opened on.
		asked[0]({ from: 3, to: 7 });
		await new Promise((r) => setTimeout(r, 50));
		flushSync();
		expect(rangeInputs()).toEqual(opened);
		asked[1]({ from: 1, to: EPISODES });
		await until(() => rangeInputs().join('-') === `1-${EPISODES}`, "this dialog's opening range");
	});
});

describe('detail route — a range not answered yet is named nowhere', () => {
	// The dialog asks the backend for Range's opening range as it enters
	// Range. Until that answer lands it names no range, not the episode
	// Download was asked from, which the answer would take back, and Start
	// download waits, busy: a confirm made meanwhile could only send a
	// range the dialog then replaces.
	const eyebrow = () => dialog()?.querySelector('.dl-eyebrow-value')?.textContent?.trim() ?? '';

	it('waits, busy, until the opening range lands, then downloads it', async () => {
		const asked = holdOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => asked.length === 1, 'the opening range to be asked');
		await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
		expect(rangeInputs()).toEqual(['', '']);
		expect(eyebrow()).toBe(m.download_range_checking());
		expect(dialog()!.textContent).toContain(m.download_range_checking());
		expect(dialog()!.textContent).not.toContain(m.download_range_error_not_a_number());
		const start = dialogButton(m.download_button_confirm())!;
		expect(start.disabled).toBe(true);
		expect(start.getAttribute('aria-busy')).toBe('true');
		start.click();
		flushSync();
		expect(downloads()).toHaveLength(0);
		asked[0]({ from: 1, to: EPISODES });
		await until(() => rangeInputs().join('-') === `1-${EPISODES}`, 'the opening range');
		expect(eyebrow()).toBe(m.download_eyebrow_value_range({ start: 1, end: EPISODES }));
		expect(dialog()!.textContent).not.toContain(m.download_range_checking());
		expect(dialogButton(m.download_button_confirm())!.getAttribute('aria-busy')).toBeNull();
		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe(`1-${EPISODES}`);
	});

	it("falls back to the whole season, saying it couldn't check, when the range can't be asked", async () => {
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				if (!body.asks.some((ask) => 'download_max' in ask)) {
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				}
				return new HttpResponse(null, { status: 503 });
			})
		);
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
		expect(rangeInputs()).toEqual(['', '']);
		expect(dialogButton(m.download_button_confirm())!.disabled).toBe(true);
		// Given up past the reader's short waits, a few seconds in all.
		await until(
			() => rangeInputs().join('-') === `1-${EPISODES}`,
			'the whole season written',
			12_000
		);
		expect(dialog()!.textContent).toContain(m.download_range_unchecked());
		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe(`1-${EPISODES}`);
	}, 20_000);
});

describe('detail route — the opening range asked no more', () => {
	/** The dialog's opening-range questions fail, counted; the page's
	 *  own steps questions are answered. */
	function failOpeningRanges() {
		const seen = { asked: 0, firstAt: undefined as number | undefined };
		server.use(
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				if (!body.asks.some((ask) => 'download_max' in ask)) {
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				}
				seen.asked += 1;
				seen.firstAt ??= Date.now();
				return new HttpResponse(null, { status: 503 });
			})
		);
		return seen;
	}

	/** Once the dialog or the page went: left while the second wait
	 *  (1.25 s after the first failure) still runs, and nothing asked in
	 *  the window after it. */
	async function askedNoMore(seen: { asked: number; firstAt?: number }) {
		const atLeave = seen.asked;
		expect(Date.now() - seen.firstAt!).toBeLessThan(1250);
		await new Promise((r) => setTimeout(r, 1400));
		expect(seen.asked).toBe(atLeave);
	}

	it('once the dialog closed', async () => {
		const seen = failOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => seen.asked > 0, 'the opening range to be asked');
		dialogButton(m.download_button_cancel())!.click();
		flushSync();
		await askedNoMore(seen);
	});

	it('once the dialog left Range', async () => {
		const seen = failOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => seen.asked > 0, 'the opening range to be asked');
		dialogButton(m.download_mode_all())!.click();
		flushSync();
		await askedNoMore(seen);
	});

	it('once the viewer typed in the range', async () => {
		const seen = failOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => seen.asked > 0, 'the opening range to be asked');
		await until(() => dialogInput(m.download_range_from_aria_label()) !== null, 'the range inputs');
		typeInto(dialogInput(m.download_range_from_aria_label())!, '2');
		await askedNoMore(seen);
	});

	it('once the page went', async () => {
		const seen = failOpeningRanges();
		await openDetailDownload();
		dialogButton(m.download_mode_range())!.click();
		flushSync();
		await until(() => seen.asked > 0, 'the opening range to be asked');
		unmount(app!);
		app = null;
		await askedNoMore(seen);
	});
});

describe('detail route — a download names the remembered version', () => {
	it('names it on a download of the whole show', async () => {
		applyChoice(KITSU_ID, 'standard');
		await openDetailDownload();
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe(`1-${EPISODES}`);
		expect(dl.searchParams.get('version')).toBe('standard');
	});

	it('names it on a download of one episode', async () => {
		applyChoice(KITSU_ID, 'standard');
		await openDetailDownload();
		await chooseRange('3', '3');

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('3');
		expect(dl.searchParams.get('version')).toBe('standard');
	});

	it('names it on a download of a range', async () => {
		applyChoice(KITSU_ID, 'standard');
		await openDetailDownload();
		await chooseRange('2', '5');

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('2-5');
		expect(dl.searchParams.get('version')).toBe('standard');
	});

	it('names no version when nothing is remembered', async () => {
		await openDetailDownload();
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe(`1-${EPISODES}`);
		expect(dl.searchParams.has('version')).toBe(false);
	});
});

// ------------------------------------------------------------------ play

const moreButton = () =>
	target.querySelector(
		`button[aria-label="${m.play_more_aria_label()}"]`
	) as HTMLButtonElement | null;

const menuItem = (label: string) =>
	Array.from(target.querySelectorAll('button[role="menuitem"]')).find((b) =>
		(b.textContent ?? '').includes(label)
	) as HTMLButtonElement | undefined;

/** Mount the play page on a playing session for episode 3 and open
 *  the download dialog from "More actions". */
async function openPlayDownload(extra: Record<string, string> = {}) {
	useShowHandlers();
	setUrl(`/play/${KITSU_ID}`, { session: 'session-1', episode: '3', kind: 'mp4', ...extra });
	app = mount(PlayPage, { target });
	await until(() => (target.textContent ?? '').includes(TITLE), 'the show detail');
	await until(() => moreButton() !== null, 'the More actions button under the player');
	// The entry refuses while the airing answer is still out; open the
	// menu until a click opens the dialog.
	await until(() => {
		if (dialog() !== null) return true;
		moreButton()!.click();
		flushSync();
		const item = menuItem(m.play_controls_menu_download());
		if (item && !item.disabled) {
			item.click();
			flushSync();
		}
		return dialog() !== null;
	}, 'the download dialog');
}

describe('play route — a download names the remembered version', () => {
	it('names it on a download of the playing episode', async () => {
		applyChoice(KITSU_ID, 'standard');
		await openPlayDownload();
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('3');
		expect(dl.searchParams.get('version')).toBe('standard');
	});

	it('names it on a download of the whole show', async () => {
		applyChoice(KITSU_ID, 'standard');
		await openPlayDownload();
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe(`1-${EPISODES}`);
		expect(dl.searchParams.get('version')).toBe('standard');
	});

	it('names no version when nothing is remembered', async () => {
		await openPlayDownload();
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('episode')).toBe('3');
		expect(dl.searchParams.has('version')).toBe(false);
	});
});

// ------------------------------------------------------------- captions

// A listing longer than the backend's track cap is cut to the tracks
// most wanted, the show's remembered language first; a download that
// named no choice would be cut by the app's language alone, and its
// subtitle files could leave out the language the viewer picked.
describe("a download names the show's remembered captions choice", () => {
	it('names it from the detail page', async () => {
		rememberCaption(KITSU_ID, 'sub', 'vi');
		await openDetailDownload();
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('caption')).toBe('vi');
	});

	it('names it from the play page', async () => {
		rememberCaption(KITSU_ID, 'sub', 'vi');
		await openPlayDownload();
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('caption')).toBe('vi');
	});

	it('names none when nothing is remembered', async () => {
		await openPlayDownload();
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.has('caption')).toBe(false);
	});
});

// A dub play starts with captions off unless the viewer turned them on
// in a dub play of the show; a dub download names the same choice.
describe('a dub download names the captions choice of a dub play', () => {
	it('names Off from the detail page, whatever the sub plays picked', async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'sub', 'vi');
		await openDetailDownload();
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
		expect(dl.searchParams.get('caption')).toBe('off');
	});

	it('names the language turned on in a dub play, from the play page', async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'dub', 'vi');
		await openPlayDownload();
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
		expect(dl.searchParams.get('caption')).toBe('vi');
	});
});

// An episode of a dub show with no dub plays in the subtitles, which its
// address says (`audio=sub`): "This episode" downloads it in the
// subtitles, naming the sub plays' choice. All goes on asking in the
// dub, naming the dub plays' choice.
describe('a download from an episode playing in the subtitles for want of a dub', () => {
	it("names the sub plays' choice for This episode", async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'sub', 'vi');
		await openPlayDownload({ audio: 'sub' });
		dialogButton(m.download_mode_this_episode())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('sub');
		expect(dl.searchParams.get('caption')).toBe('vi');
	});

	it("names the dub plays' choice for All", async () => {
		rememberAudio(KITSU_ID, 'dub');
		rememberCaption(KITSU_ID, 'sub', 'vi');
		await openPlayDownload({ audio: 'sub' });
		dialogButton(m.download_mode_all())!.click();
		flushSync();

		const dl = await confirmDownload();
		expect(dl.searchParams.get('mode')).toBe('dub');
		expect(dl.searchParams.get('caption')).toBe('off');
	});
});
