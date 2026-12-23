// Acceptance: a Continue row that recorded no show reads its stored
// mapping and its remembered title match together, and its card draws
// once a match is found, without waiting for the title match to be
// written back. Each of those reads waits its turn on the API lane the
// rest of Home shares; one after another, a cold launch drew such a card
// last of all.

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

const ROW = { ep_no: '2', id: 'hianime:demon-slayer-47', title: 'Demon Slayer' };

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

describe('a Continue row with no recorded show', () => {
	it('asks its title match while its stored mapping is still out', async () => {
		const titleMatches: string[] = [];
		let answerMap!: () => void;
		server.use(
			...homeHandlers({ history: [ROW] }, [
				http.get(`${API_BASE}/api/allmanga-kitsu-map/:showId`, async () => {
					await new Promise<void>((resolve) => (answerMap = resolve));
					return HttpResponse.json<string | null>(null);
				}),
				http.get(`${API_BASE}/api/title-match`, ({ request }) => {
					titleMatches.push(new URL(request.url).searchParams.get('title') ?? '');
					return HttpResponse.json<string | null>('201');
				}),
				http.get(`${API_BASE}/api/kitsu/anime/201`, () =>
					HttpResponse.json<KitsuAnimeRef>(kitsuRef('201', 'Demon Slayer', 26))
				)
			])
		);
		app = mount(HomePage, { target });

		await until(() => answerMap !== undefined, 'the stored mapping to be asked');
		await until(() => titleMatches.length > 0, 'the title match, beside the mapping');
		answerMap();
		await until(() => cardNamed('Demon Slayer'), 'the card to draw from its title match');
		expect(titleMatches).toEqual(['Demon Slayer']);
	});

	it('draws its card before the title match it found is written back', async () => {
		const writes: unknown[] = [];
		let answerWrite: () => void = () => {};
		server.use(
			...homeHandlers({ history: [ROW] }, [
				http.post(`${API_BASE}/api/kitsu/search`, () =>
					HttpResponse.json<KitsuAnimeRef[]>([kitsuRef('201', 'Demon Slayer', 26)])
				),
				http.put(`${API_BASE}/api/title-match`, async ({ request }) => {
					// Noted as it arrives, before its body is read.
					writes.push(request.url);
					// Held until the card has drawn.
					await new Promise<void>((resolve) => (answerWrite = resolve));
					return new HttpResponse(null, { status: 204 });
				})
			])
		);
		app = mount(HomePage, { target });

		try {
			await until(() => cardNamed('Demon Slayer'), 'the card to draw');
			expect(writes).toHaveLength(1);
		} finally {
			answerWrite();
		}
	});
});
