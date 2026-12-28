// Acceptance: removing a Continue card forgets where its show was left,
// even when Kitsu could not be asked at that moment.
//
// A removed card's show keeps its resume points while another card may
// still be of the same show, and whether it is can take a Kitsu read.
// When that read failed, the points used to stay for good: the next play
// of the show resumed from where it was left before the removal. The
// cleanup now asks again quietly over the next minute, with nothing on
// screen, and forgets them once it can tell.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { homeHandlers, kitsuRef } from './home-handlers';
import { factsSeen } from '../../src/lib/availability/steps-facts';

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
import { toastStore } from '../../src/lib/toasts/store.svelte';

import type { KitsuAnimeRef } from '../../src/lib/api';
import { errorAnswer } from '../answers';

const REMOVED = 'Cowboy Bebop';
const REMAINING = 'Trigun';
const POSITIONS = 'ani-gui.watch-positions';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

type FlagsBridge = { aniGui?: { flags?: Record<string, boolean> } };
let bridge: FlagsBridge['aniGui'] | null = null;

/** The video sources' rollout switch in the state `on` names, and a
 *  backend launched in it. */
function switchState(on: boolean, name: string) {
	factsSeen(`${name}-${on}-before`);
	factsSeen(`${name}-${on}`);
	if (!on) return;
	const w = window as unknown as FlagsBridge;
	bridge = w.aniGui;
	w.aniGui = { ...w.aniGui, flags: { ...w.aniGui?.flags, video_sources: true } };
}

beforeEach(() => {
	vi.useFakeTimers();
	vi.spyOn(console, 'warn').mockImplementation(() => {});
	vi.spyOn(console, 'info').mockImplementation(() => {});
	__resetApiBaseForTests(API_BASE);
	window.localStorage.clear();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	if (bridge !== null) (window as unknown as FlagsBridge).aniGui = bridge ?? undefined;
	bridge = null;
	vi.restoreAllMocks();
	vi.useRealTimers();
});

/** Poll under fake timers, stepping the clock 10 ms at a time. */
async function until(predicate: () => boolean, what: string, steps = 4000) {
	for (let i = 0; i < steps; i++) {
		if (predicate()) return;
		await vi.advanceTimersByTimeAsync(10);
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

const cell = (title: string) =>
	Array.from(target.querySelectorAll<HTMLElement>('.resume-cell')).find((c) =>
		c.textContent?.includes(title)
	) ?? null;
const kept = (): unknown[] => JSON.parse(window.localStorage.getItem(POSITIONS) ?? '[]');

for (const on of [false, true]) {
	describe(`a removed Continue card, with the switch ${on ? 'on' : 'off'}`, () => {
		it("forgets its show's resume points once Kitsu answers again, with nothing on screen", async () => {
			switchState(on, 'removal-forgets-later');
			const kitsu = { down: true, asked: 0 };
			server.use(
				...homeHandlers(
					{
						history: [
							{ ep_no: '3', id: 'allanime-a', title: REMOVED, kitsu_id: '1' },
							{ ep_no: '2', id: 'allanime-b', title: REMAINING, kitsu_id: '2' }
						]
					},
					[
						http.get(`${API_BASE}/api/kitsu/anime/1`, () =>
							HttpResponse.json<KitsuAnimeRef>(kitsuRef('1', REMOVED, 26))
						),
						http.get(`${API_BASE}/api/kitsu/anime/2`, () => {
							kitsu.asked += 1;
							return kitsu.down
								? errorAnswer(500)
								: HttpResponse.json<KitsuAnimeRef>(kitsuRef('2', REMAINING, 26));
						}),
						http.delete(
							`${API_BASE}/api/history/:id`,
							() => new HttpResponse(null, { status: 204 })
						)
					]
				)
			);
			window.localStorage.setItem(POSITIONS, JSON.stringify([['1:4', 300]]));
			app = mount(HomePage, { target });
			await until(() => cell(REMOVED) !== null, 'the card to remove');

			cell(REMOVED)!.querySelector<HTMLButtonElement>('.resume-delete')!.click();
			const confirm = () =>
				Array.from(document.querySelectorAll('button')).find(
					(b) => b.textContent?.trim() === m.home_delete_confirm_button()
				) ?? null;
			await until(() => confirm() !== null, 'the confirm dialog');
			const before = kitsu.asked;
			confirm()!.click();
			await until(() => cell(REMOVED) === null, 'the card to leave');
			await until(() => kitsu.asked > before, 'the remaining card to be asked after');
			expect(kept()).toEqual([['1:4', 300]]);

			kitsu.down = false;
			await vi.advanceTimersByTimeAsync(60_000);

			expect(kept()).toEqual([]);
			expect(toastStore.items).toEqual([]);
		});
	});
}
