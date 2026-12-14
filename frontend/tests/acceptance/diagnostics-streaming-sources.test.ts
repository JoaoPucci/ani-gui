// Acceptance: Diagnostics' "Streaming sources" section, the one place
// in the app that names sources, their checks and sites. With the
// rollout switch off it is not there, and nothing is asked. With it
// on, each source in its order: its switch and standing, its trusts
// with their evidence, last good day and days left (an expired one
// said plainly), its dub, length and card-check counts, its
// self-check hits and since when it is under the full check, and the
// shows it could not be asked for by number, with why. A self-check
// record that cannot be read is said to be so.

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
import { dayOf } from '../../src/lib/sources/diagnostics-view';

import type {
	AppInfo,
	HistoryEntry,
	SourceDiagnostics,
	SourcesDiagnostics,
	TrustRow
} from '../../src/lib/api';
import { appInfoAnswer, errorAnswer } from '../answers';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let asked = 0;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	localStorage.clear();
	asked = 0;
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
	localStorage.clear();
	delete (window as unknown as { aniGui?: unknown }).aniGui;
});

function launchedWith(on: boolean) {
	(window as unknown as { aniGui?: unknown }).aniGui = { flags: { video_sources: on } };
}

function serve(told: SourcesDiagnostics | 'fails') {
	server.use(
		http.get(`${API_BASE}/api/sources/diagnostics`, () => {
			asked += 1;
			return told === 'fails' ? errorAnswer(503) : HttpResponse.json<SourcesDiagnostics>(told);
		})
	);
}

const NOON = new Date(2026, 11, 4, 12, 0).getTime() / 1000;

const trusted = (over: Partial<TrustRow> = {}): TrustRow => ({
	check: 'dub_same_as_sub',
	standing: 'trusted',
	study: 'fake-dub',
	sample: '0 of 106 dub pages fake',
	measured_on: '2026-12-06',
	good_through: '2027-03-06',
	days_left: 82,
	expired: false,
	...over
});

const checked: TrustRow = {
	check: 'length',
	standing: 'checked',
	study: 'flag-compare',
	sample: '1 wrong file in 42',
	measured_on: '2026-12-06',
	expired: false
};

function source(id: string, over: Partial<SourceDiagnostics> = {}): SourceDiagnostics {
	return {
		id,
		name: `Source ${id}`,
		on: true,
		usable_here: true,
		reachable: true,
		strikes: 0,
		by_number: true,
		trusts: [trusted(), checked],
		dub: {
			tracks_with_dub: 13,
			tracks_no_dub: 0,
			real: 6,
			same_as_sub: 1,
			unknown: 0,
			on_trust: 9
		},
		length: { near: 212, far_confirmed: 3, far_lost: 1, far_alone: 4, no_kitsu_length: 9 },
		cards: { yes: 341, no: 58, not_known: 12 },
		...over
	};
}

const TOLD: SourcesDiagnostics = {
	sources: [
		source('first', {
			reachable: false,
			since: NOON,
			strikes: 3,
			next_trial_at: NOON + 1200,
			self_check: {
				seen: 40,
				sampled: 4,
				clean: 3,
				unknown: 0,
				hits: [{ at: NOON, kitsu_id: '7', title: 'A Caught Show', episode: '1' }],
				full_check_since: NOON
			}
		}),
		source('second', {
			trusts: [trusted({ days_left: -2, expired: true }), checked],
			self_check: { seen: 9, sampled: 9, clean: 7, unknown: 0, hits: [], rechecking: 7 }
		}),
		source('third', { by_number: false, on: false })
	],
	order: [
		trusted({ check: 'first_first', study: 'flag-compare, fake-dub', sample: 'wrong file 1 of 42' })
	],
	self_check_readable: true,
	recheck_of: 20,
	unasked: [{ kitsu_id: '9', title: 'A Show With No Number', why: 'no_number', at: NOON }]
};

const section = () =>
	target.querySelector('[data-testid="sources-diagnostics"]') as HTMLElement | null;
const block = (id: string) =>
	(section()?.querySelector(`[data-source="${id}"]`) ?? null) as HTMLElement | null;
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ');
const trustRows = (id: string) =>
	[...(block(id)?.querySelectorAll('[data-testid="trust-row"]') ?? [])].map((tr) =>
		[...tr.querySelectorAll('td')].map((td) => td.textContent?.trim() ?? '')
	);

describe('with the rollout switch off', () => {
	it('Diagnostics has no Streaming sources section, and asks nothing', async () => {
		launchedWith(false);
		serve(TOLD);
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(target.textContent).toContain(m.diagnostics_title()), {
			timeout: 3000
		});
		await new Promise((r) => setTimeout(r, 50));
		expect(section()).toBeNull();
		expect(asked).toBe(0);
	});
});

describe('with the rollout switch on', () => {
	it('shows each source with its switch, standing, trusts and counts', async () => {
		launchedWith(true);
		serve(TOLD);
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('third')).not.toBeNull(), { timeout: 3000 });
		expect(text(section()?.querySelector('h2'))).toContain(m.diagnostics_sources_section());
		expect(text(block('first')?.querySelector('h3'))).toBe('Source first');
		expect(text(block('first'))).toContain(m.diagnostics_sources_strikes());
		expect(text(block('first'))).toContain('3');
		expect(text(block('third'))).toContain(m.diagnostics_sources_off());
		expect(trustRows('first')).toEqual([
			[
				m.diagnostics_sources_check_dub(),
				m.diagnostics_sources_state_local(),
				'fake-dub',
				'0 of 106 dub pages fake',
				'2026-12-06',
				'2027-03-06',
				'82'
			],
			[
				m.diagnostics_sources_check_length(),
				m.diagnostics_sources_state_checked(),
				'flag-compare',
				'1 wrong file in 42',
				'2026-12-06',
				m.diagnostics_sources_no_gate(),
				''
			]
		]);
		expect(trustRows('second')[0][6]).toBe(m.diagnostics_sources_expired());
		const first = text(block('first'));
		for (const label of [
			m.diagnostics_sources_dub_on_trust(),
			m.diagnostics_sources_length_far_alone(),
			m.diagnostics_sources_cards_unknown()
		]) {
			expect(first).toContain(label);
		}
		expect(first).toContain('341');
		const order = section()?.querySelector('[data-testid="sources-order"]');
		expect(text(order)).toContain('first_first');
		expect(text(order)).toContain('2027-03-06');
	});

	it("shows the self-check's hits, its full check and a recheck", async () => {
		launchedWith(true);
		serve(TOLD);
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		expect(text(block('first'))).toContain(
			m.diagnostics_sources_dub_hit({ date: dayOf(NOON), show: 'A Caught Show', episode: '1' })
		);
		expect(text(block('first'))).toContain(
			m.diagnostics_sources_dub_full_since({ date: dayOf(NOON) })
		);
		expect(text(block('second'))).toContain(
			m.diagnostics_sources_dub_rechecking({ n: 7, total: 20 })
		);
	});

	it('a source this build cannot make says so, and no health of a site nobody asks', async () => {
		launchedWith(true);
		serve({
			...TOLD,
			sources: TOLD.sources.map((s) =>
				s.id === 'first' ? { ...s, usable_here: false, reachable: true } : s
			)
		});
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		expect(text(block('first'))).toContain(m.diagnostics_sources_not_here());
		expect(text(block('first'))).not.toContain(m.diagnostics_sources_reachable());
		expect(text(block('second'))).toContain(m.diagnostics_sources_reachable());
	});

	it('a source this build cannot make shows no strikes or trial it will never have', async () => {
		launchedWith(true);
		serve({
			...TOLD,
			sources: TOLD.sources.map((s) =>
				s.id === 'first'
					? { ...s, usable_here: false, reachable: false, strikes: 3, next_trial_at: NOON }
					: s
			)
		});
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		expect(text(block('first'))).toContain(m.diagnostics_sources_not_here());
		expect(text(block('first'))).not.toContain(m.diagnostics_sources_strikes());
		expect(text(block('first'))).not.toContain(m.diagnostics_sources_next_trial());
		expect(text(block('second'))).toContain(m.diagnostics_sources_strikes());
	});

	it('a trusted line dated after today says so where its last good day would be', async () => {
		launchedWith(true);
		const ahead = trusted({
			measured_on: '2027-01-20',
			good_through: '2027-04-20',
			days_left: 127,
			expired: true
		});
		serve({
			...TOLD,
			sources: TOLD.sources.map((s) => (s.id === 'first' ? { ...s, trusts: [ahead] } : s))
		});
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(trustRows('first')).toHaveLength(1), { timeout: 3000 });
		const [cells] = trustRows('first');
		expect(cells[5]).toBe(m.diagnostics_sources_dated_ahead());
		expect(cells[6]).toBe(m.diagnostics_sources_expired());
		expect(text(block('first'))).not.toContain('2027-04-20');
	});

	it('lists the shows that could not be asked by number once, naming the sources asked by number', async () => {
		launchedWith(true);
		serve(TOLD);
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		const line = m.diagnostics_sources_by_number_row({
			show: 'A Show With No Number',
			reason: m.diagnostics_sources_why_no_number()
		});
		const unasked = section()?.querySelector('[data-testid="sources-unasked"]') ?? null;
		expect(unasked).not.toBeNull();
		expect(unasked?.querySelector('h3')?.textContent).toContain(m.diagnostics_sources_by_number());
		expect(text(unasked)).toContain(
			m.diagnostics_sources_by_number_sources({ names: 'Source first, Source second' })
		);
		expect(text(unasked)).toContain(line);
		// Once: not repeated under each source.
		expect(text(section()).split(line)).toHaveLength(2);
		for (const id of ['first', 'second', 'third']) {
			expect(text(block(id))).not.toContain(m.diagnostics_sources_by_number());
		}
	});

	it('has no list of shows not asked by number when no source is asked by number', async () => {
		launchedWith(true);
		serve({ ...TOLD, sources: TOLD.sources.map((s) => ({ ...s, by_number: false })) });
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		expect(section()?.querySelector('[data-testid="sources-unasked"]') ?? null).toBeNull();
	});

	it('says the self-check record cannot be read, and never shows it as empty', async () => {
		launchedWith(true);
		serve({
			...TOLD,
			self_check_readable: false,
			sources: TOLD.sources.map((s) => ({ ...s, self_check: undefined }))
		});
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(block('first')).not.toBeNull(), { timeout: 3000 });
		expect(text(section())).toContain(m.diagnostics_sources_record_unreadable());
		expect(text(block('first'))).toContain(m.diagnostics_sources_dub_full_since_unknown());
	});

	it('says so when the section cannot be read', async () => {
		launchedWith(true);
		serve('fails');
		app = mount(DiagnosticsPage, { target });
		await vi.waitFor(() => expect(text(section())).toContain(m.diagnostics_sources_failed()), {
			timeout: 3000
		});
	});
});
