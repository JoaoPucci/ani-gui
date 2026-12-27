// Acceptance: a guessed Continue card's pill, pressed before its card's
// check was even sent, does not stay busy for good.
//
// Home checks its Continue rows a few at a time (a handful of probes at
// once).
// A card further down waits in that queue, its check not sent, for as
// long as the probes ahead of it take; one that never answers holds it
// there. Its "Not what you watched?" pill waits for the card's check.
// When the bound on that check ran from when it was sent, a pill
// pressed on a queued card waited with no limit. A pill pressed while
// no bound runs for its card starts one at the press; on Home the
// card's bound now runs from when it begins to wait, and the press
// keeps that one. Past either, the picker opens naming no episode, the
// card drawn without a number ("Next episode"), as for a check out past
// its bound.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';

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
// A card's check is given up a second after it begins to wait.
vi.mock('$lib/availability/check-bound', () => ({ CHECK_BOUND_MS: 1000 }));

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AvailabilityArgs, AvailabilityResponse, KitsuAnimeRef } from '../../src/lib/api';
import { availabilityAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

/** Five shows, one row each: the checks sent first never answer, and
 *  Home sends fewer than five at once, so the fifth row's is never sent. */
const SHOWS = ['Queue One', 'Queue Two', 'Queue Three', 'Queue Four', 'Queue Five'];
const LAST = SHOWS[SHOWS.length - 1];

class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener() {}
	close() {}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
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
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

/** The card of `title`. */
const cardOf = (title: string) =>
	Array.from(target.querySelectorAll<HTMLElement>('.resume-cell')).find((c) =>
		(c.textContent ?? '').includes(title)
	) ?? null;
const pillOf = (title: string) => cardOf(title)?.querySelector<HTMLButtonElement>('.resume-link');

function serveQueue() {
	const probed: string[] = [];
	server.use(
		...homeHandlers(
			{ history: SHOWS.map((title, i) => ({ ep_no: '10', id: `row-${i + 1}`, title })) },
			[
				http.post(`${API_BASE}/api/kitsu/search`, async ({ request }) => {
					const { query } = (await request.json()) as { query: string };
					const i = SHOWS.findIndex((t) => query.startsWith(t));
					return HttpResponse.json<KitsuAnimeRef[]>(
						i < 0 ? [] : [kitsuRef(String(9300 + i), SHOWS[i], 12)]
					);
				}),
				http.post(`${API_BASE}/api/availability`, async ({ request }) => {
					const { title } = (await request.json()) as AvailabilityArgs;
					probed.push(title);
					if (title !== LAST) await new Promise<never>(() => {});
					return HttpResponse.json<AvailabilityResponse>(
						availabilityAnswer({ available: true, episode_count: 12 })
					);
				}),
				http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
					const body = (await request.json()) as StepsAsks;
					return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
				}),
				// The card's line, which its pill's picker opens for.
				http.post(`${API_BASE}/api/history/link-group`, async ({ request }) => {
					const body = (await request.json()) as { card: string };
					return HttpResponse.json<string[]>([body.card]);
				})
			]
		)
	);
	return probed;
}

describe("a guessed card's pill, its card's check not sent", () => {
	it('opens the picker naming no episode once the bound passes, the card drawn without a number', async () => {
		const probed = serveQueue();
		app = mount(HomePage, { target });
		await until(() => pillOf(LAST) != null, "the last card's pill");
		await until(() => probed.length > 0, 'the first checks to be sent');
		expect(probed).not.toContain(LAST);
		pillOf(LAST)!.click();
		await until(() => pillOf(LAST)?.getAttribute('aria-busy') === 'true', 'the pill to wait');
		await until(() => document.querySelector('dialog')?.open === true, 'the picker', 4000);
		const text = document.querySelector('dialog')!.textContent ?? '';
		expect(text).toContain(m.detail_link_dialog_body_no_episode({ title: LAST }));
		expect(cardOf(LAST)?.textContent).toContain(m.home_resume_next_episode());
		expect(cardOf(LAST)?.textContent).not.toContain(m.detail_play_unchecked());
		expect(probed, "the card's check is still not sent").not.toContain(LAST);
	});
});
