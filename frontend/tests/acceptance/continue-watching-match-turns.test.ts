// Acceptance: Home's Continue strip asks its rows' matches in strip
// order, six at a time. Each match is a read of the backend's API, on
// the lane the hero's own reads share; asked all at once, a long strip
// queued the hero and the cards on screen behind rows below the fold.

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

import HomePage from '../../src/routes/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';

import type { KitsuAnimeRef } from '../../src/lib/api';

const ROWS = Array.from({ length: 9 }, (_, i) => ({
	ep_no: '1',
	id: `hianime:show-${i}-${i}`,
	title: `Show ${i}`,
	kitsu_id: String(101 + i)
}));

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

const cardNamed = (title: string) =>
	Array.from(target.querySelectorAll('button')).some((b) => b.textContent?.includes(title));

describe("Home's Continue strip", () => {
	it('matches its first six rows first, and the rest as turns free up', async () => {
		const asked: string[] = [];
		const answer = new Map<string, () => void>();
		server.use(
			...homeHandlers({ history: ROWS }, [
				http.post(`${API_BASE}/api/continue/warm`, () => new HttpResponse(null, { status: 204 })),
				http.get(`${API_BASE}/api/kitsu/anime/:id`, async ({ params }) => {
					const id = String(params.id);
					asked.push(id);
					await new Promise<void>((resolve) => answer.set(id, resolve));
					return HttpResponse.json<KitsuAnimeRef>(kitsuRef(id, `Kitsu ${id}`, 12));
				})
			])
		);
		app = mount(HomePage, { target });

		await until(() => asked.length >= 6, "the first six rows' matches");
		// Time for any further read to have gone out.
		await new Promise((r) => setTimeout(r, 200));
		expect(asked).toEqual(['101', '102', '103', '104', '105', '106']);

		answer.get('102')!();
		await until(() => cardNamed('Kitsu 102'), 'the answered card to draw');
		await until(() => asked.length === 7, 'the next row to be asked');
		expect(asked[6]).toBe('107');

		for (const id of ['101', '103', '104', '105', '106', '107']) answer.get(id)!();
		await until(() => asked.length === 9, 'every row to be asked');
		expect(asked.slice(7)).toEqual(['108', '109']);
		for (const id of ['108', '109']) answer.get(id)!();
		await until(() => cardNamed('Kitsu 109'), 'the last card to draw');
	});
});
