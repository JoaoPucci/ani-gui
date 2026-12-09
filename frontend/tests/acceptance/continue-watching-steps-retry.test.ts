// Where a Continue card goes is the backend's answer to the steps
// route (`POST /api/availability/steps`), asked on this machine. A
// failure there is the backend briefly out of reach, and the card asks
// again rather than staying a skeleton for the rest of the visit.

import { describe, it, vi, beforeEach, afterEach } from 'vitest';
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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AvailabilityResponse, KitsuAnimeRef } from '../../src/lib/api';
import { availabilityAnswer, errorAnswer } from '../answers';
import { fakeSteps } from '../../src/test/steps-fake';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';
const SHOW = 'Cowboy Bebop';
const ANNOUNCED = 26;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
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

const carrying = (el: Element | null) => el?.textContent?.includes(SHOW) ?? false;
/** The resolved row. Only this branch renders a button. */
const resumeButton = () => Array.from(target.querySelectorAll('button')).find(carrying) ?? null;

/**
 * Mount the home route for one history row, with a steps route that
 * fails every question the first two times it is asked, and wait until the
 * row's availability probe has been answered.
 */
async function mountRow(opts: { watched: number; probedCap: number }) {
	let probeAnswered = false;
	const failures = new Map<string, number>();
	server.use(
		...homeHandlers({ history: [{ ep_no: String(opts.watched), id: 'allanime-1', title: SHOW }] }, [
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, ANNOUNCED)])
			),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const asked = (await request.json()) as StepsAsks;
				const key = JSON.stringify(asked);
				const failed = failures.get(key) ?? 0;
				if (failed < 2) {
					failures.set(key, failed + 1);
					return errorAnswer(500);
				}
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(asked.asks) });
			}),
			http.post(`${API_BASE}/api/availability`, () => {
				probeAnswered = true;
				return HttpResponse.json<AvailabilityResponse>(
					availabilityAnswer({ available: true, episode_count: opts.probedCap })
				);
			})
		])
	);

	app = mount(HomePage, { target });
	await until(() => probeAnswered, 'the availability probe to be answered');
}

/** The episode the card is offering, read from its rendered label. */
const offers = (episode: number) =>
	resumeButton()?.textContent?.includes(m.home_resume_episode_label({ episode })) ?? false;

describe('Continue Watching, the steps route failing twice', () => {
	it('asks again, and offers the next episode', async () => {
		await mountRow({ watched: 3, probedCap: ANNOUNCED });
		await until(() => offers(4), 'the card to offer episode 4');
	});
});
