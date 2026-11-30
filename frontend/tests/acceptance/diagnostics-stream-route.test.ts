// Acceptance: the Debug page shows the stream route as the backend
// reads it — whether the direct route's flag is on and where the
// launch's flags came from, the providers the launch asks in order, and
// how often each answered since the flag was first on. Off, the launch
// asks hianime alone; on, the video hosts first. A failed read says so.

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { http, HttpResponse } from 'msw';
import { mount, unmount } from 'svelte';

import { API_BASE, server } from './setup';
import { page } from './page-state.svelte';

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

import DiagnosticsPage from '../../src/routes/diagnostics/+page.svelte';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';

import type { AppInfo, HistoryEntry, StreamRouteView } from '../../src/lib/api';
import { appInfoAnswer, errorAnswer } from '../answers';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	server.use(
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
		http.get(`${API_BASE}/api/history`, () => HttpResponse.json<HistoryEntry[]>([]))
	);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
});

const section = () => target.querySelector('[data-testid="stream-route"]') as HTMLElement | null;
const text = () => section()?.textContent ?? '';
const flagLine = () => section()?.querySelector('[data-testid="stream-route-flag"]');

function serve(view: StreamRouteView) {
	server.use(
		http.get(`${API_BASE}/api/diagnostics/stream-route`, () =>
			HttpResponse.json<StreamRouteView>(view)
		)
	);
}

describe('the Debug page shows the stream route', () => {
	it('off: the flag off from the defaults, hianime alone, nothing counted', async () => {
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(flagLine()).not.toBeNull(), { timeout: 3000 });
		expect(section()?.querySelector('h2')?.textContent).toBe(m.diagnostics_section_stream_route());
		expect(flagLine()?.getAttribute('data-on')).toBe('false');
		expect(text()).toContain(
			m.diagnostics_stream_route_flag({
				name: 'direct_route_first',
				state: m.diagnostics_hero_walk_flag_off()
			})
		);
		expect(text()).toContain(
			m.diagnostics_hero_walk_origin({ origin: m.diagnostics_hero_walk_origin_defaults() })
		);
		expect(text()).toContain(m.diagnostics_stream_route_order({ order: 'hianime' }));
		expect(text()).toContain(
			m.diagnostics_stream_route_counts({ direct: 0, fallback: 0, unplaced: 0 })
		);
	});

	it('on: the flag on from a signed file, the video hosts first, and who answered', async () => {
		serve({
			flag: { name: 'direct_route_first', on: true, origin: 'file' },
			order: ['megaplay', 'hianime'],
			counts: { direct: 41, fallback: 2, unplaced: 1 }
		});
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(flagLine()?.getAttribute('data-on')).toBe('true'), {
			timeout: 3000
		});
		expect(text()).toContain(
			m.diagnostics_stream_route_flag({
				name: 'direct_route_first',
				state: m.diagnostics_hero_walk_flag_on()
			})
		);
		expect(text()).toContain(m.diagnostics_stream_route_order({ order: 'megaplay, hianime' }));
		expect(text()).toContain(
			m.diagnostics_stream_route_counts({ direct: 41, fallback: 2, unplaced: 1 })
		);
	});

	it('says so when the route cannot be read', async () => {
		server.use(http.get(`${API_BASE}/api/diagnostics/stream-route`, () => errorAnswer(500)));
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(text()).toContain(m.diagnostics_stream_route_failed()), {
			timeout: 3000
		});
	});
});
