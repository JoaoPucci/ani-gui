// Acceptance: how long a Continue card waits for its check, and which
// cards are checked first.
//
// A card names no episode until its row's check lands, and Home checks
// four rows at a time. A card queued behind four checks that never
// answer waited for good: its bound only started once its own check was
// sent, which never happened. The bound now counts from when the card
// begins to wait, so past it the card is drawn without a number ("Next
// episode"), whether its check was ever sent or not.
//
// Rows are matched in whatever order their matches land, and each was
// queued for its check in that order: a card at the end of the strip,
// matched first, went ahead of the cards on screen. Queued checks now
// go in strip order, the strip's first cards (the ones on screen)
// first.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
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

vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 900 }));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type {
	AvailabilityBatchResponse,
	AvailabilityResponse,
	KitsuAnimeRef
} from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

beforeEach(() => {
	forgetNavigationListeners();
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	target.remove();
	vi.restoreAllMocks();
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const title = (n: number) => `Strip Show ${n}`;

/** The strip's row `n`'s card. */
const card = (n: number) =>
	Array.from(target.querySelectorAll<HTMLElement>('.resume-cell')).find((c) =>
		c.textContent?.includes(title(n))
	) ?? null;

/** Whether the strip's row `n` is matched: its card is the clickable
 *  one, no longer the placeholder drawn from history. */
const matched = (n: number) => card(n)?.querySelector('button.resume-card') != null;

/** The row of the strip a request's body names, by its show's title. */
async function rowOf(request: Request): Promise<number | null> {
	const text = await request.text();
	const found = /Strip Show (\d+)/.exec(text);
	return found ? Number(found[1]) : null;
}

/** Home with `rows` rows, `Strip Show 1` first. Each row's match lands
 *  after `matchDelay(n)` ms. A row's check answers once `answer(n)`
 *  settles. Returns the rows in the order their checks were sent. */
function mountStrip(
	rows: number,
	matchDelay: (n: number) => number,
	answer: (n: number) => Promise<void>
): number[] {
	const sent: number[] = [];
	const history = Array.from({ length: rows }, (_, i) => ({
		ep_no: '1',
		id: `row-${i + 1}`,
		title: title(i + 1)
	}));
	server.use(
		...homeHandlers({ history, mode: 'sub' }, [
			http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
				const n = await rowOf(request);
				if (n === null) return HttpResponse.json<KitsuAnimeRef[]>([]);
				await new Promise((r) => setTimeout(r, matchDelay(n)));
				return HttpResponse.json<KitsuAnimeRef[]>([kitsuRef(`10${n}`, title(n), 12)]);
			}),
			http.post(`${API_BASE}/api/availability/batch`, () =>
				HttpResponse.json<AvailabilityBatchResponse>({ cached: {}, playable_episode_counts: {} })
			),
			http.post(`${API_BASE}/api/availability`, async ({ request }) => {
				const n = await rowOf(request);
				if (n === null) return errorAnswer(400);
				sent.push(n);
				await answer(n);
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: 12 })
				);
			}),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		])
	);
	app = mount(HomePage, { target });
	return sent;
}

const never = () => new Promise<void>(() => {});

for (const on of [false, true]) {
	describe(`Continue cards waiting for their checks, with the switch ${on ? 'on' : 'off'}`, () => {
		it('a card queued behind checks that never answer is drawn without a number, its own never sent', async () => {
			switchState(on, 'check-waits-bound');
			// Four checks out, none answering: the fifth row's is never sent.
			const sent = mountStrip(
				5,
				(n) => (n === 5 ? 200 : 0),
				(n) => (n === 5 ? Promise.resolve() : never())
			);
			await until(() => card(5) !== null, 'the fifth card');
			await until(
				() => (card(5)?.textContent ?? '').includes(m.home_resume_next_episode()),
				'the fifth card drawn without a number, past its bound from when it began to wait'
			);
			expect(card(5)?.textContent ?? '').not.toContain(m.detail_play_unchecked());
			expect(sent).not.toContain(5);
		});

		it('queued checks go in strip order, whatever order the rows were matched in', async () => {
			switchState(on, 'check-waits-order');
			// Matches land last row first. Home sends three background
			// checks at a time and holds a fourth ready behind them: rows
			// 6, 5 and 4 go, 3 waits next in line, and rows 2 and 1 queue
			// behind it, 2 matched first.
			const release: Array<() => void> = [];
			const sent = mountStrip(
				6,
				(n) => (7 - n) * 60,
				() => new Promise<void>((r) => release.push(r))
			);
			await until(() => sent.length === 3, 'three checks out');
			expect(sent).toEqual([6, 5, 4]);
			// A card is drawn from history before its match lands: wait for
			// both rows' matches, which queue their checks.
			await until(() => matched(1) && matched(2), 'every row matched');
			// A check answers: the one next in line goes, and of the rows
			// queued the strip's first card is handed on behind it.
			release.shift()?.();
			await until(() => sent.length === 4, 'a fourth check');
			expect(sent[3]).toBe(3);
			release.shift()?.();
			await until(() => sent.length === 5, 'a fifth check');
			expect(sent[4]).toBe(1);
			for (const r of release.splice(0)) r();
			await until(() => sent.length === 6, 'the last check');
			expect(sent[5]).toBe(2);
			for (const r of release.splice(0)) r();
		});
	});
}
