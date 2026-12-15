// Acceptance: a language change reloads the page only once every
// settings write held back or still out has landed.
//
// Changing the language saves it, then reloads the page so every word
// is drawn again. The reload ends the page, and what it had not yet
// sent with it. A switch pressed off while another switch's save is
// out waits for that save before it joins the writes, so a reload that
// followed the language's own write alone could come before that
// press was saved, and lose it.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig } from './home-handlers';
import { appInfoAnswer } from '../answers';
import { m } from '../../src/lib/paraglide/messages';

const reload = vi.hoisted(() => ({ asked: [] as string[] }));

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
// The language's runtime flip reloads the page: here it is only noted.
vi.mock('$lib/paraglide/runtime', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/lib/paraglide/runtime')>()),
	setLocale: (locale: string) => void reload.asked.push(locale)
}));

import SettingsPage from '../../src/routes/settings/+page.svelte';
import {
	__resetApiBaseForTests,
	type AppInfo,
	type Config,
	type SourceRow,
	type SourcesList
} from '../../src/lib/api';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	reload.asked = [];
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: true } };
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	delete (window as unknown as { aniGui?: unknown }).aniGui;
});

function sourceRow(id: string, off: readonly string[]): SourceRow {
	return {
		id,
		name: `Source ${id}`,
		on: !off.includes(id),
		locked: false,
		usable_here: true,
		reachable: true,
		strikes: 0,
		health_stamp: 0,
		sites: [`${id}.invalid`],
		servers_of: [],
		line: { key: 'settings_sources_line_most' },
		still_served_by: []
	};
}

/** Settings whose writes are held until released, read as last saved. */
function heldSettings(start: Config) {
	let stored = start;
	const writes: { body: Config; release: (ok?: boolean) => void }[] = [];
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(stored)),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			const ok = await new Promise<boolean>((resolve) =>
				writes.push({ body, release: (ok = true) => resolve(ok) })
			);
			if (!ok) return new HttpResponse('refused', { status: 500 });
			stored = body;
			return new HttpResponse(null, { status: 204 });
		}),
		http.get(`${API_BASE}/api/app-info`, () =>
			HttpResponse.json<AppInfo>(
				appInfoAnswer({
					version: '0.19.0',
					history_path: '/home/u/.local/state/ani-gui/history',
					proxy_base_url: API_BASE,
					removed_legacy_paths: []
				})
			)
		),
		http.get(`${API_BASE}/api/sources`, () =>
			HttpResponse.json<SourcesList>({
				sources: ['first', 'second', 'third'].map((id) => sourceRow(id, stored.sources_off ?? []))
			})
		)
	);
	return { writes, stored: () => stored };
}

const switchOf = (id: string) =>
	target.querySelector<HTMLInputElement>(
		`[data-testid="source-list"] [data-source="${id}"] input[type="checkbox"]`
	);
const language = () => target.querySelector<HTMLSelectElement>('select.select-input');
const autoPlay = () =>
	target.querySelector<HTMLInputElement>(
		`input[aria-label="${m.settings_auto_play_next_aria_label()}"]`
	);
function pick(locale: string) {
	const select = language()!;
	select.value = locale;
	select.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('a language change while a switch press is still queued', () => {
	it('reloads the page only once that press has saved', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('first')!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Pressed off while first's save is out: it waits for it.
		switchOf('second')!.click();
		const select = language()!;
		select.value = 'ru';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		backend.writes[0].release();
		// The language's write goes next.
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.locale).toBe('ru');
		backend.writes[1].release();
		// The queued press's write follows, and the page has not reloaded.
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		expect(reload.asked).toEqual([]);
		backend.writes[2].release();
		await vi.waitFor(() => expect(reload.asked).toEqual(['ru']), { timeout: 3000 });
		expect(backend.stored()).toMatchObject({ locale: 'ru', sources_off: ['first', 'second'] });
	});

	it('a language that could not be saved does not reload, and says the save failed', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		let refused = 0;
		server.use(
			http.put(`${API_BASE}/api/settings`, async ({ request }) => {
				if (refused > 0) return undefined; // the held writes, which land
				refused += 1;
				await request.text();
				return new HttpResponse('disk full', { status: 500 });
			})
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		const select = language()!;
		select.value = 'ru';
		select.dispatchEvent(new Event('change', { bubbles: true }));
		await vi.waitFor(() => expect(target.textContent).toContain(m.settings_error_save_headline()), {
			timeout: 3000
		});
		// Nothing is left out for the drain to wait on.
		await new Promise((r) => setTimeout(r, 100));
		expect(reload.asked).toEqual([]);
		expect(backend.stored().locale).toBe('en');
		// The language picked is not the page's: the select shows the one
		// in use, and the next save does not carry the other.
		expect(language()!.value).toBe('en');
		switchOf('first')!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.stored().sources_off).toEqual(['first']), {
			timeout: 3000
		});
		expect(backend.stored().locale).toBe('en');
		expect(reload.asked).toEqual([]);
	});

	it('a language an earlier write already saved reloads, though its own write fails', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 3000 });
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Pressed again, then the language picked, both behind that write.
		autoPlay()!.click();
		pick('ru');
		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		// Built at its turn, the second press's write carries the language.
		expect(backend.writes[1].body.locale).toBe('ru');
		backend.writes[1].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		backend.writes[2].release(false);
		await vi.waitFor(() => expect(reload.asked).toEqual(['ru']), { timeout: 3000 });
		expect(backend.stored().locale).toBe('ru');
	});

	it('a language picked while another is saving is kept when that one fails', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		pick('es-419');
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.locale).toBe('es-419');
		backend.writes[1].release();
		await vi.waitFor(() => expect(reload.asked).toEqual(['es-419']), { timeout: 3000 });
		expect(backend.stored().locale).toBe('es-419');
	});

	it('a language whose write fails once Settings is left reloads nothing', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		unmount(app);
		app = null;
		backend.writes[0].release(false);
		await new Promise((r) => setTimeout(r, 100));
		expect(reload.asked).toEqual([]);
		expect(backend.stored().locale).toBe('en');
	});

	it('the last of three picks is the one kept, the first failing', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		pick('en');
		pick('ru');
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		backend.writes[2].release();
		await vi.waitFor(() => expect(reload.asked).toEqual(['ru']), { timeout: 3000 });
		expect(backend.stored().locale).toBe('ru');
	});

	it('a latest pick that fails after an older one saved reloads into the one stored', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		pick('en');
		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(false);
		// The app, its select and config.toml end on the same language.
		await vi.waitFor(() => expect(reload.asked).toEqual(['ru']), { timeout: 3000 });
		expect(language()!.value).toBe('ru');
		expect(backend.stored().locale).toBe('ru');
	});

	it('a latest pick that fails after an older one saved, Settings left, reloads nothing', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(language()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		pick('en');
		unmount(app);
		app = null;
		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(false);
		await new Promise((r) => setTimeout(r, 100));
		expect(reload.asked).toEqual([]);
		expect(backend.stored().locale).toBe('ru');
	});

	it('a pick saved and draining does not reload once a newer pick is made', async () => {
		const backend = heldSettings({ ...appConfig(), locale: 'en', sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 3000 });
		pick('ru');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Another save, behind ru's.
		autoPlay()!.click();
		// ru's write lands: ru waits for the auto-play save to drain.
		backend.writes[0].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		// Spanish picked while that save is out.
		pick('es-419');
		backend.writes[1].release();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		expect(backend.writes[2].body.locale).toBe('es-419');
		// The Russian reload must not come while Spanish is pending.
		await new Promise((r) => setTimeout(r, 50));
		expect(reload.asked).toEqual([]);
		backend.writes[2].release();
		await vi.waitFor(() => expect(reload.asked).toEqual(['es-419']), { timeout: 3000 });
		expect(backend.stored().locale).toBe('es-419');
	});
});
