// Acceptance: a Continue row whose probe throws in one of Home's own
// callbacks gives its card up rather than leaving it waiting.
//
// A Continue card names no episode until its row's check lands
// ($lib/history/checked-rows.svelte). Home's load probes each row and
// says when its check landed; a callback of Home's that threw while the
// probe's answer was taken skipped that, and the card sat busy, naming
// nothing, until the check's bound ran out, or for good when the throw
// came before the check was sent. The case breaks the step Home takes
// the probe's count through, once, and asks that the card is drawn at
// once without a number ("Next episode": nothing says where it goes),
// the throw logged once and escaping nowhere.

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
// The step Home takes a probe's count through, broken once for a count.
const broken = vi.hoisted(() => ({ thrown: null as Error | null }));
vi.mock('$lib/history/cap-authority', async (importOriginal) => {
	const real = await importOriginal<typeof import('$lib/history/cap-authority')>();
	return {
		...real,
		createCapAuthority: (...args: Parameters<typeof real.createCapAuthority>) => {
			const authority = real.createCapAuthority(...args);
			return {
				...authority,
				resolveLoaderCap: (...r: Parameters<typeof authority.resolveLoaderCap>) => {
					const thrown = broken.thrown;
					if (thrown && r[1].count !== null) {
						broken.thrown = null;
						throw thrown;
					}
					return authority.resolveLoaderCap(...r);
				}
			};
		}
	};
});

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { factsSeen } from '../../src/lib/availability/steps-facts';

import type { KitsuAnimeRef } from '../../src/lib/api';
import type { Steps, StepsAsks } from '../../src/lib/availability/steps';

const SHOW = 'Trigun';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it: no steps answer kept from another case is
 *  taken again. */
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
	broken.thrown = null;
	server.use(
		...homeHandlers({ history: [{ ep_no: '3', id: 'listing:trigun-1', title: SHOW }] }, [
			http.post(`${API_BASE}/api/kitsu/search`, () =>
				HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('1', SHOW, 26)])
			),
			http.post(`${API_BASE}/api/availability/steps`, async ({ request }) => {
				const body = (await request.json()) as StepsAsks;
				return HttpResponse.json<{ steps: Steps[] }>({ steps: fakeSteps(body.asks) });
			})
		])
	);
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

const card = () =>
	Array.from(target.querySelectorAll<HTMLButtonElement>('button.resume-card')).find((b) =>
		b.textContent?.includes(SHOW)
	) ?? null;

for (const on of [false, true]) {
	describe(`a Continue row whose probe throws in Home's callback, with the switch ${on ? 'on' : 'off'}`, () => {
		it('draws the card at once without a number, logged once, nothing escaping', async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const escaped: unknown[] = [];
			const note = (e: unknown) => escaped.push(e);
			process.on('unhandledRejection', note);
			try {
				switchState(on, 'probe-throws');
				const thrown = new Error('the count could not be taken');
				broken.thrown = thrown;
				app = mount(HomePage, { target });
				await until(() => card() !== null, 'the card');
				await until(
					() =>
						card()!.getAttribute('aria-busy') !== 'true' &&
						(card()!.textContent ?? '').includes(m.home_resume_next_episode()),
					'the card drawn without a number'
				);
				await new Promise((r) => setTimeout(r, 50));
				expect(escaped).toEqual([]);
				expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
			} finally {
				process.off('unhandledRejection', note);
			}
		});
	});
}
