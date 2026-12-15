// Acceptance: Settings' "Streaming sources" list. With the video
// sources' rollout switch off, Settings is as released: no section,
// and nothing asked of the sources' routes. With it on, the list draws
// what the backend answers: each source's line, the sites it contacts,
// whether it answers, the line under a source switched off whose
// servers another still plays from, and the locked last switch with
// its line. A switch saves the settings' switched-off list and reads
// the rows again; the locked one saves nothing; a write the backend
// refuses is told. "Check now" asks every source that is on and never
// one switched off, and says what each said; a switched-off row's own
// "Check" asks that one source once.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';
import { appConfig } from './home-handlers';
import { appInfoAnswer, errorAnswer } from '../answers';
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

import SettingsPage from '../../src/routes/settings/+page.svelte';
import { pendingWrites } from '../../src/lib/settings/pending-writes';
import {
	__resetApiBaseForTests,
	type AppInfo,
	type Config,
	type SourceRow,
	type SourceCheckAnswer,
	type SourcesList
} from '../../src/lib/api';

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
	delete (window as unknown as { aniGui?: unknown }).aniGui;
	vi.useRealTimers();
});

/** Start the clock at `at`, this computer's time, and let it run on.
 *  A row gives the time alone on the day it is read and the day with
 *  it before, so a case that reads the real clock draws the other form
 *  when it runs just past midnight. Only `Date` is faked: the page's
 *  timers and the waits below stay real. Each poll of `vi.waitFor`
 *  also moves the faked clock on 50 ms, which no case here is near a
 *  day's edge to notice. */
function clockFrom(at: Date) {
	vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true });
	vi.setSystemTime(at);
}

/** `secs` as the row gives it: `options` say which form. */
function timeOf(secs: number, options: Intl.DateTimeFormatOptions): string {
	return new Intl.DateTimeFormat('en', options).format(secs * 1000);
}

/** Open the window with the rollout switch `on` or off. */
function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
}

function row(id: string, over: Partial<SourceRow> = {}): SourceRow {
	return {
		id,
		name: `Source ${id}`,
		on: true,
		locked: false,
		usable_here: true,
		reachable: true,
		strikes: 0,
		health_stamp: 0,
		sites: [`${id}.invalid`],
		servers_of: [],
		line: { key: 'settings_sources_line_most' },
		still_served_by: [],
		...over
	};
}

/** The three rows as the backend draws them with everything on: the
 *  second speaks of the first, the third's list points at both. */
const ALL_ON: SourceRow[] = [
	row('first'),
	row('second', { line: { key: 'settings_sources_line_same', about: 'Source first' } }),
	row('third', {
		line: { key: 'settings_sources_line_listing' },
		servers_of: ['Source first', 'Source second']
	})
];

interface Seen {
	puts: Config[];
	checks: unknown[];
	lists: number;
}

/** The backend: settings with `off` stored, `lists` answered in turn by
 *  the list route (the last one again once they run out), `checked` by
 *  "Check now", and a write answered `put`. */
function useBackend(
	lists: SourceRow[][],
	opts: { off?: string[]; checked?: SourceRow[]; put?: () => HttpResponse<never> } = {}
): Seen {
	const seen: Seen = { puts: [], checks: [], lists: 0 };
	// Read as the last write to land left them, as the backend does.
	let stored: Config = { ...appConfig(), sources_off: opts.off ?? [] };
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(stored)),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			seen.puts.push(body);
			if (opts.put) return opts.put();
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
		http.get(`${API_BASE}/api/sources`, () => {
			const at = Math.min(seen.lists, lists.length - 1);
			seen.lists += 1;
			return HttpResponse.json<SourcesList>({ sources: lists[at] });
		}),
		http.post(`${API_BASE}/api/sources/check`, async ({ request }) => {
			seen.checks.push(await request.json());
			return HttpResponse.json<SourceCheckAnswer>({
				sources: opts.checked ?? lists[lists.length - 1],
				checked: true
			});
		})
	);
	return seen;
}

/** The settings route's writes, each held until released, in the order
 *  they arrive: `landed` is the settings as the last write to finish
 *  left them, and what a read answers. Taken over after `useBackend`. */
function heldWrites(start: Config) {
	const writes: { body: Config; release: (ok: boolean) => void }[] = [];
	let landed = start;
	server.use(
		http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(landed)),
		http.put(`${API_BASE}/api/settings`, async ({ request }) => {
			const body = (await request.json()) as Config;
			const ok = await new Promise<boolean>((resolve) => writes.push({ body, release: resolve }));
			if (!ok) return errorAnswer(500);
			landed = body;
			return new HttpResponse(null, { status: 204 });
		})
	);
	return { writes, landed: () => landed };
}

const autoPlay = () =>
	target.querySelector(
		`input[aria-label="${m.settings_auto_play_next_aria_label()}"]`
	) as HTMLInputElement | null;

const cacheCap = () =>
	target.querySelector(
		`input[aria-label="${m.settings_image_cache_cap_aria_label()}"]`
	) as HTMLInputElement | null;

/** Type `value` into the image cache cap, whose write waits 300 ms. */
function typeCacheCap(value: string) {
	const input = cacheCap()!;
	input.value = value;
	input.dispatchEvent(new Event('input', { bubbles: true }));
}

const section = () => target.querySelector('[data-testid="source-list"]') as HTMLElement | null;
const rowOf = (id: string) =>
	(section()?.querySelector(`[data-source="${id}"]`) ?? null) as HTMLElement | null;
const switchOf = (id: string) =>
	(rowOf(id)?.querySelector('input[type="checkbox"]') ?? null) as HTMLInputElement | null;
const checkOf = (id: string) =>
	(rowOf(id)?.querySelector('button') ?? null) as HTMLButtonElement | null;
const checkOn = () =>
	(section()?.querySelector('[data-testid="sources-check-on"]') ??
		null) as HTMLButtonElement | null;
const said = () => section()?.querySelector('[role="status"]')?.textContent ?? '';

async function settled() {
	await vi.waitFor(() => expect(target.textContent).toContain(m.settings_section_library_title()), {
		timeout: 3000
	});
}

describe('with the rollout switch off', () => {
	it('Settings has no Streaming sources section, and asks nothing of the sources', async () => {
		launchedWith(false);
		const seen = useBackend([ALL_ON]);
		app = mount(SettingsPage, { target });
		await settled();
		await new Promise((r) => setTimeout(r, 50));
		expect(section()).toBeNull();
		expect(target.textContent).not.toContain(m.settings_sources_section_title());
		expect(seen.lists).toBe(0);
	});
});

describe('with the rollout switch on', () => {
	it('lists the sources in their order, each with its line and the sites it contacts', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('third')).not.toBeNull(), { timeout: 3000 });
		expect(section()?.querySelector('h2')?.textContent).toContain(
			m.settings_sources_section_title()
		);
		const ids = [...(section()?.querySelectorAll('[data-source]') ?? [])].map((el) =>
			el.getAttribute('data-source')
		);
		expect(ids).toEqual(['first', 'second', 'third']);
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_line_most());
		expect(rowOf('second')?.textContent).toContain(
			m.settings_sources_line_same({ name: 'Source first' })
		);
		expect(rowOf('third')?.textContent).toContain(
			m.settings_sources_contacts_and_servers({
				sites: 'third.invalid',
				others: m.settings_sources_list_and({ first: 'Source first', second: 'Source second' })
			})
		);
		expect(rowOf('first')?.textContent).toContain(
			m.settings_sources_contacts({ sites: 'first.invalid' })
		);
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_reachable());
		expect(switchOf('first')?.getAttribute('aria-label')).toBe(
			m.settings_sources_switch_aria({ name: 'Source first' })
		);
	});

	it('a switched-off source whose servers another still plays from says so', async () => {
		launchedWith(true);
		useBackend(
			[[row('first', { on: false, still_served_by: ['Source third'] }), ALL_ON[1], ALL_ON[2]]],
			{ off: ['first'] }
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('first')).not.toBeNull(), { timeout: 3000 });
		expect(switchOf('first')?.checked).toBe(false);
		expect(rowOf('first')?.textContent).toContain(
			m.settings_sources_still_served({ other: 'Source third' })
		);
	});

	it('a source that does not answer says since when, and that the app skips it', async () => {
		launchedWith(true);
		clockFrom(new Date(2026, 11, 16, 12, 0));
		const since = Math.floor(Date.now() / 1000) - 900;
		useBackend([[row('first', { reachable: false, since, strikes: 2 }), ALL_ON[1], ALL_ON[2]]]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('first')).not.toBeNull(), { timeout: 3000 });
		const time = timeOf(since, { hour: '2-digit', minute: '2-digit' });
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_unreachable({ time }));
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_unreachable_note());
	});

	it('a source that has not answered since before midnight gives the day with the time', async () => {
		launchedWith(true);
		clockFrom(new Date(2026, 11, 16, 0, 5));
		const since = Math.floor(Date.now() / 1000) - 900;
		useBackend([[row('first', { reachable: false, since, strikes: 2 }), ALL_ON[1], ALL_ON[2]]]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('first')).not.toBeNull(), { timeout: 3000 });
		const dated = timeOf(since, {
			month: 'short',
			day: 'numeric',
			hour: '2-digit',
			minute: '2-digit'
		});
		const text = rowOf('first')?.textContent ?? '';
		expect(text).toContain(m.settings_sources_unreachable({ time: dated }));
		expect(text).not.toContain(
			m.settings_sources_unreachable({
				time: timeOf(since, { hour: '2-digit', minute: '2-digit' })
			})
		);
		expect(text).toContain(m.settings_sources_unreachable_note());
	});

	it('a switch saves the switched-off list, and the rows are read again', async () => {
		launchedWith(true);
		const after = [
			ALL_ON[0],
			row('second', {
				on: false,
				line: ALL_ON[1].line,
				still_served_by: ['Source third']
			}),
			ALL_ON[2]
		];
		const seen = useBackend([ALL_ON, after]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(seen.puts).toHaveLength(1), { timeout: 3000 });
		expect(seen.puts[0].sources_off).toEqual(['second']);
		await vi.waitFor(
			() =>
				expect(rowOf('second')?.textContent).toContain(
					m.settings_sources_still_served({ other: 'Source third' })
				),
			{ timeout: 3000 }
		);
		expect(switchOf('second')?.checked).toBe(false);
	});

	it('the last source on keeps its switch: pressing it saves nothing and says why', async () => {
		launchedWith(true);
		const one = [
			row('first', { on: false }),
			row('second', { on: false, line: ALL_ON[1].line }),
			row('third', { locked: true, line: ALL_ON[2].line, servers_of: ALL_ON[2].servers_of })
		];
		const seen = useBackend([one], { off: ['first', 'second'] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('third')).not.toBeNull(), { timeout: 3000 });
		expect(switchOf('third')?.getAttribute('aria-disabled')).toBe('true');
		expect(rowOf('third')?.textContent).toContain(m.settings_sources_locked());
		switchOf('third')?.click();
		await vi.waitFor(() => expect(said()).toContain(m.settings_sources_locked()), {
			timeout: 3000
		});
		expect(switchOf('third')?.checked).toBe(true);
		await new Promise((r) => setTimeout(r, 50));
		expect(seen.puts).toHaveLength(0);
	});

	it('a switch drawn free, pressed while a save leaves it the last on, waits and then says why, saving nothing', async () => {
		launchedWith(true);
		const before = [ALL_ON[0], ALL_ON[1], row('third', { on: false, line: ALL_ON[2].line })];
		const after = [
			row('first', { locked: true }),
			row('second', { on: false, line: ALL_ON[1].line }),
			row('third', { on: false, line: ALL_ON[2].line })
		];
		useBackend([before, after], { off: ['third'] });
		const backend = heldWrites({ ...appConfig(), sources_off: ['third'] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Drawn free: the second's save is still out.
		expect(switchOf('first')?.getAttribute('aria-disabled')).toBe('false');
		switchOf('first')?.click();
		await vi.waitFor(() => expect(switchOf('first')?.getAttribute('aria-busy')).toBe('true'), {
			timeout: 3000
		});
		expect(switchOf('first')?.checked).toBe(true);
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(said()).toContain(m.settings_sources_locked()), {
			timeout: 3000
		});
		expect(switchOf('first')?.checked).toBe(true);
		expect(switchOf('first')?.getAttribute('aria-busy')).toBe('false');
		await new Promise((r) => setTimeout(r, 50));
		expect(backend.writes).toHaveLength(1);
		// No second write: nothing was refused for leaving no source on.
		expect(backend.landed().sources_off).toEqual(['third', 'second']);
	});

	it('a setting changed while a write is out is saved after it, so neither lands over the other', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		const autoPlayWas = autoPlay()!.checked;
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// The switch is pressed while that write is out.
		switchOf('second')?.click();
		await new Promise((r) => setTimeout(r, 50));
		expect(backend.writes).toHaveLength(1);
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.landed().sources_off).toEqual(['second']), {
			timeout: 3000
		});
		expect(backend.landed().auto_play_next).toBe(!autoPlayWas);
	});

	it("a setting changed while a switch's write is out carries the list the backend kept when that write fails", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		expect(backend.writes[0].body.sources_off).toEqual(['second']);
		const autoPlayWas = autoPlay()!.checked;
		autoPlay()!.click();
		await new Promise((r) => setTimeout(r, 50));
		expect(backend.writes).toHaveLength(1);
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual([]);
		expect(backend.writes[1].body.auto_play_next).toBe(!autoPlayWas);
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.landed().auto_play_next).toBe(!autoPlayWas), {
			timeout: 3000
		});
		expect(backend.landed().sources_off).toEqual([]);
		await vi.waitFor(() => expect(switchOf('second')?.checked).toBe(true), { timeout: 3000 });
	});

	it("a value typed while a switch's write is out is saved with the list the backend kept when that write fails", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		typeCacheCap('750');
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual([]);
		expect(backend.writes[1].body.image_cache_cap_mb).toBe(750);
		backend.writes[1].release(true);
	});

	it("a value typed while a switch's write waits for another is saved with the switch's list", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		switchOf('second')?.click();
		// The switch's save is queued behind the auto-play write.
		await new Promise((r) => setTimeout(r, 20));
		typeCacheCap('750');
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual(['second']);
		backend.writes[1].release(true);
		// The typed value's write, after the switch's: it carries the list.
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		expect(backend.writes[2].body.image_cache_cap_mb).toBe(750);
		backend.writes[2].release(true);
		await vi.waitFor(() => expect(backend.landed().image_cache_cap_mb).toBe(750), {
			timeout: 3000
		});
		expect(backend.landed().sources_off).toEqual(['second']);
	});

	it("a value typed just before a switch is pressed is saved even when the switch's write fails", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		typeCacheCap('750');
		switchOf('second')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(false);
		// The typed value's own write still goes, with the list kept.
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.image_cache_cap_mb).toBe(750);
		expect(backend.writes[1].body.sources_off).toEqual([]);
		backend.writes[1].release(true);
	});

	it('a value typed just before another setting changes is saved even when that write fails', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(autoPlay()).not.toBeNull(), { timeout: 3000 });
		typeCacheCap('750');
		autoPlay()!.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.image_cache_cap_mb).toBe(750);
		backend.writes[1].release(true);
	});

	it("a switch's failed save stays told when a typed value's write lands after it", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		typeCacheCap('750');
		switchOf('second')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.landed().image_cache_cap_mb).toBe(750), {
			timeout: 3000
		});
		await new Promise((r) => setTimeout(r, 50));
		// The typed value saved, but the switch's change did not.
		expect(target.querySelector('[role="alert"] .state-headline')?.textContent?.trim()).toBe(
			m.settings_error_save_headline()
		);
	});

	it("a switch's failed save stays told when a switch pressed before it was told lands", async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('second')?.click();
		switchOf('third')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		backend.writes[0].release(false);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual(['third']);
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.landed().sources_off).toEqual(['third']), {
			timeout: 3000
		});
		await new Promise((r) => setTimeout(r, 50));
		// The third switch saved, but the second's change did not.
		expect(target.querySelector('[role="alert"] .state-headline')?.textContent?.trim()).toBe(
			m.settings_error_save_headline()
		);
		// A press made once the failure was told takes it down when it lands.
		switchOf('third')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		backend.writes[2].release(true);
		await vi.waitFor(() => expect(target.querySelector('[role="alert"]')).toBeNull(), {
			timeout: 3000
		});
	});

	it('a typed value is sent as the page closes, not after it', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(cacheCap()).not.toBeNull(), { timeout: 3000 });
		typeCacheCap('750');
		unmount(app);
		app = null;
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 250 });
		expect(backend.writes[0].body.image_cache_cap_mb).toBe(750);
		backend.writes[0].release(true);
	});

	it('a close while a switch pressed off waits for the save before it is held until that press has saved', async () => {
		launchedWith(true);
		const told: boolean[] = [];
		(window as unknown as { aniGui: { settings: unknown } }).aniGui.settings = {
			pending: (p: boolean) => told.push(p),
			onFlush: () => {}
		};
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('first')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Pressed off while first's save is out: it waits for it.
		switchOf('second')?.click();
		// The window closes, and asks for the writes to be flushed.
		let flushed = false;
		const flush = pendingWrites.flush().then(() => (flushed = true));
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual(['first', 'second']);
		expect(flushed).toBe(false);
		backend.writes[1].release(true);
		await flush;
		expect(backend.landed().sources_off).toEqual(['first', 'second']);
		// The window was told writes wait from the first press to the last
		// save, never that none did in between.
		expect(told).toEqual([true, false]);
	});

	it('a switch pressed off behind a save, with Settings left, is decided on the rows read after that save', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: ['first', 'third'] });
		// The rows answer what the writes landed: the last source on is
		// locked.
		server.use(
			http.get(`${API_BASE}/api/sources`, () => {
				const off = backend.landed().sources_off ?? [];
				const on = ALL_ON.filter((r) => !off.includes(r.id));
				return HttpResponse.json<SourcesList>({
					sources: ALL_ON.map((r) => ({
						...r,
						on: !off.includes(r.id),
						locked: on.length === 1 && on[0].id === r.id
					}))
				});
			})
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		await vi.waitFor(() => expect(switchOf('second')?.getAttribute('aria-disabled')).toBe('true'), {
			timeout: 3000
		});
		// first on: its save is out, and second, pressed off, waits for it.
		switchOf('first')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(switchOf('second')?.getAttribute('aria-busy')).toBe('true'), {
			timeout: 3000
		});
		// Settings is left.
		unmount(app);
		app = null;
		backend.writes[0].release(true);
		// With first on, second may go off: its press is saved.
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual(['third', 'second']);
		backend.writes[1].release(true);
		await vi.waitFor(() => expect(backend.landed().sources_off).toEqual(['third', 'second']), {
			timeout: 3000
		});
	});

	it('a switch pressed off behind a save that leaves it the last on, with Settings left, saves nothing', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: ['third'] });
		let lists = 0;
		server.use(
			http.get(`${API_BASE}/api/sources`, () => {
				lists += 1;
				const off = backend.landed().sources_off ?? [];
				const on = ALL_ON.filter((r) => !off.includes(r.id));
				return HttpResponse.json<SourcesList>({
					sources: ALL_ON.map((r) => ({
						...r,
						on: !off.includes(r.id),
						locked: on.length === 1 && on[0].id === r.id
					}))
				});
			})
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		// first off: its save is out, and second, pressed off, waits for
		// it. Drawn free, second is not drawn locked.
		switchOf('first')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		switchOf('second')?.click();
		await vi.waitFor(() => expect(switchOf('second')?.getAttribute('aria-busy')).toBe('true'), {
			timeout: 3000
		});
		unmount(app);
		app = null;
		const listsAtLeave = lists;
		backend.writes[0].release(true);
		// The rows are read after first's save, the page gone: second is
		// the last on, and its press saves nothing.
		await vi.waitFor(() => expect(lists).toBeGreaterThan(listsAtLeave), { timeout: 3000 });
		await new Promise((r) => setTimeout(r, 50));
		expect(backend.writes).toHaveLength(1);
		expect(backend.landed().sources_off).toEqual(['third', 'first']);
	});

	it('a page opened again while a switch press is still queued reads after that press saves', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		const backend = heldWrites({ ...appConfig(), sources_off: [] });
		// The settings and the rows answer what the writes landed.
		server.use(
			http.get(`${API_BASE}/api/settings`, () => HttpResponse.json<Config>(backend.landed())),
			http.get(`${API_BASE}/api/sources`, () =>
				HttpResponse.json<SourcesList>({
					sources: ALL_ON.map((r) => ({
						...r,
						on: !(backend.landed().sources_off ?? []).includes(r.id)
					}))
				})
			)
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('second')).not.toBeNull(), { timeout: 3000 });
		switchOf('first')?.click();
		await vi.waitFor(() => expect(backend.writes).toHaveLength(1), { timeout: 3000 });
		// Pressed off while first's save is out: it waits for it.
		switchOf('second')?.click();
		unmount(app);
		app = mount(SettingsPage, { target });
		await new Promise((r) => setTimeout(r, 50));
		backend.writes[0].release(true);
		await vi.waitFor(() => expect(backend.writes).toHaveLength(2), { timeout: 3000 });
		expect(backend.writes[1].body.sources_off).toEqual(['first', 'second']);
		backend.writes[1].release(true);
		// The page opened again draws what that press saved…
		await vi.waitFor(() => expect(switchOf('second')?.checked).toBe(false), { timeout: 3000 });
		expect(switchOf('first')?.checked).toBe(false);
		// …and its saves carry it.
		typeCacheCap('750');
		await vi.waitFor(() => expect(backend.writes).toHaveLength(3), { timeout: 3000 });
		expect(backend.writes[2].body.sources_off).toEqual(['first', 'second']);
		backend.writes[2].release(true);
		await vi.waitFor(() => expect(backend.landed().image_cache_cap_mb).toBe(750), {
			timeout: 3000
		});
	});

	it('a write the backend refuses is told, and the rows show what it kept', async () => {
		launchedWith(true);
		const seen = useBackend([ALL_ON], {
			put: () =>
				errorAnswer(409, {
					kind: 'sources_all_off',
					key: 'error.settings.sources_all_off',
					detail: 'a video source stays on'
				})
		});
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(switchOf('first')).not.toBeNull(), { timeout: 3000 });
		switchOf('first')?.click();
		await vi.waitFor(
			() => expect(target.textContent).toContain(m.backend_error_settings_sources_all_off()),
			{ timeout: 3000 }
		);
		expect(seen.puts).toHaveLength(1);
		await vi.waitFor(() => expect(switchOf('first')?.checked).toBe(true), { timeout: 3000 });
	});

	it('"Check now" asks each source that is on, says what each said and when', async () => {
		launchedWith(true);
		const since = Math.floor(Date.now() / 1000) - 600;
		const down = [
			row('first', { reachable: false, since, strikes: 1 }),
			row('second', { on: false }),
			ALL_ON[2]
		];
		const after = [ALL_ON[0], row('second', { on: false }), ALL_ON[2]];
		const seen = useBackend([down, after], { checked: after });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(checkOn()).not.toBeNull(), { timeout: 3000 });
		expect(checkOn()?.textContent).toContain(m.settings_sources_check_now());
		expect(checkOn()?.getAttribute('aria-label')).toBe(m.settings_sources_check_on_aria());
		// The rows that are on carry no check of their own.
		expect(checkOf('first')).toBeNull();
		expect(checkOf('third')).toBeNull();
		checkOn()?.click();
		await vi.waitFor(
			() =>
				expect(said()).toContain(m.settings_sources_check_said_reachable({ name: 'Source third' })),
			{ timeout: 3000 }
		);
		expect(said()).toContain(m.settings_sources_check_said_reachable({ name: 'Source first' }));
		// The switched-off source is never asked by it.
		expect(seen.checks.map((c) => (c as { source: string }).source).sort()).toEqual([
			'first',
			'third'
		]);
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_reachable());
		expect(rowOf('first')?.textContent).not.toContain(m.settings_sources_unreachable_note());
		const checkedAt = rowOf('first')?.textContent ?? '';
		expect(checkedAt).toMatch(new RegExp(m.settings_sources_checked_at({ time: '.+' })));
	});

	it("a switched-off source is asked only by its own row's check, once", async () => {
		launchedWith(true);
		const rows = [ALL_ON[0], row('second', { on: false }), ALL_ON[2]];
		const seen = useBackend([rows], { checked: rows });
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(checkOf('second')).not.toBeNull(), { timeout: 3000 });
		expect(checkOf('second')?.textContent?.trim()).toBe(m.settings_sources_check_row());
		expect(checkOf('second')?.getAttribute('aria-label')).toBe(
			m.settings_sources_check_now_aria({ name: 'Source second' })
		);
		checkOf('second')?.click();
		await vi.waitFor(
			() =>
				expect(said()).toContain(
					m.settings_sources_check_said_reachable({ name: 'Source second' })
				),
			{ timeout: 3000 }
		);
		expect(seen.checks).toEqual([{ source: 'second' }]);
		expect(rowOf('second')?.textContent).toMatch(
			new RegExp(m.settings_sources_checked_at({ time: '.+' }))
		);
	});

	it("an answer read before another source's check recorded it does not draw that source back down", async () => {
		launchedWith(true);
		const since = Math.floor(Date.now() / 1000) - 600;
		const at = (health_stamp: number, thirdUp: boolean): SourceRow[] => [
			{ ...ALL_ON[0], health_stamp },
			{ ...ALL_ON[1], health_stamp },
			thirdUp
				? { ...ALL_ON[2], health_stamp }
				: { ...ALL_ON[2], reachable: false, since, strikes: 1, health_stamp }
		];
		// The settings and app info; the list and the checks are answered
		// by the handlers below, which take precedence.
		useBackend([at(1, false)]);
		// The first source's answer was read while the third was still
		// down, and comes in after the third's check found it answering.
		let releaseFirst = () => {};
		const firstHeld = new Promise<void>((resolve) => (releaseFirst = resolve));
		let releaseRead = () => {};
		const readHeld = new Promise<void>((resolve) => (releaseRead = resolve));
		let reads = 0;
		server.use(
			http.post(`${API_BASE}/api/sources/check`, async ({ request }) => {
				const { source } = (await request.json()) as { source: string };
				if (source === 'first') {
					await firstHeld;
					return HttpResponse.json<SourceCheckAnswer>({ sources: at(2, false), checked: true });
				}
				return HttpResponse.json<SourceCheckAnswer>({ sources: at(3, true), checked: true });
			}),
			http.get(`${API_BASE}/api/sources`, async () => {
				reads += 1;
				if (reads > 1) await readHeld;
				return HttpResponse.json<SourcesList>({ sources: reads > 1 ? at(4, true) : at(1, false) });
			})
		);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(checkOn()).not.toBeNull(), { timeout: 3000 });
		expect(rowOf('third')?.textContent).toContain(m.settings_sources_unreachable_note());
		checkOn()?.click();
		await vi.waitFor(
			() => expect(rowOf('third')?.textContent).toContain(m.settings_sources_reachable()),
			{ timeout: 3000 }
		);
		releaseFirst();
		// Every answer is in; the read after them is held.
		await vi.waitFor(() => expect(checkOn()?.getAttribute('aria-busy')).toBe('false'), {
			timeout: 3000
		});
		expect(rowOf('third')?.textContent).toContain(m.settings_sources_reachable());
		expect(rowOf('third')?.textContent).not.toContain(m.settings_sources_unreachable_note());
		releaseRead();
		// The read after the answers is drawn, and says what each found.
		await vi.waitFor(
			() =>
				expect(said()).toContain(m.settings_sources_check_said_reachable({ name: 'Source third' })),
			{ timeout: 3000 }
		);
		expect(reads).toBe(2);
		expect(rowOf('third')?.textContent).toContain(m.settings_sources_reachable());
	});

	it('a source this build cannot make offers no check and says nothing of its site', async () => {
		launchedWith(true);
		useBackend([[row('first', { usable_here: false, on: false }), ALL_ON[1], ALL_ON[2]]]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('first')).not.toBeNull(), { timeout: 3000 });
		expect(rowOf('first')?.textContent).toContain(m.settings_sources_not_here());
		expect(rowOf('first')?.textContent).not.toContain(m.settings_sources_reachable());
		expect(checkOf('first')).toBeNull();
		expect(rowOf('first')?.textContent).not.toContain(m.settings_sources_check_row());
	});

	it('a source left on that this build cannot make shows no health and no note of it', async () => {
		launchedWith(true);
		const since = Math.floor(Date.now() / 1000) - 900;
		useBackend([
			[
				row('first', { usable_here: false, reachable: false, since, strikes: 3 }),
				ALL_ON[1],
				ALL_ON[2]
			]
		]);
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(rowOf('first')).not.toBeNull(), { timeout: 3000 });
		const text = rowOf('first')?.textContent ?? '';
		expect(text).toContain(m.settings_sources_not_here());
		expect(text).not.toMatch(new RegExp(m.settings_sources_unreachable({ time: '.+' })));
		expect(text).not.toContain(m.settings_sources_unreachable_note());
		expect(text).not.toContain(m.settings_sources_alone_note());
		expect(text).not.toContain(m.settings_sources_check_now());
	});

	it('says so when the list cannot be read', async () => {
		launchedWith(true);
		useBackend([ALL_ON]);
		server.use(http.get(`${API_BASE}/api/sources`, () => errorAnswer(503)));
		app = mount(SettingsPage, { target });
		await vi.waitFor(() => expect(section()?.textContent).toContain(m.settings_sources_unread()), {
			timeout: 3000
		});
	});
});
