import { describe, expect, it } from 'vitest';

import type { SourceDiagnostics, SourcesDiagnostics, TrustRow, Unasked } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import {
	cardLines,
	checkLabel,
	dayOf,
	daysLeftText,
	dubLines,
	gateText,
	hitText,
	lengthLines,
	orderTrustState,
	readDiagnostics,
	selfCheckLines,
	standingText,
	trustState,
	whyText
} from './diagnostics-view';

function trust(over: Partial<TrustRow> = {}): TrustRow {
	return {
		check: 'dub_same_as_sub',
		standing: 'trusted',
		study: 'a-study',
		sample: '0 of 10',
		measured_on: '2026-12-06',
		good_through: '2027-03-06',
		days_left: 82,
		expired: false,
		...over
	};
}

function source(over: Partial<SourceDiagnostics> = {}): SourceDiagnostics {
	return {
		id: 'a',
		name: 'A',
		on: true,
		usable_here: true,
		reachable: true,
		strikes: 0,
		by_number: true,
		trusts: [trust()],
		dub: {
			tracks_with_dub: 1,
			tracks_no_dub: 2,
			real: 3,
			same_as_sub: 4,
			unknown: 5,
			on_trust: 6
		},
		length: { near: 7, far_confirmed: 8, far_lost: 9, far_alone: 10, no_kitsu_length: 11 },
		cards: { yes: 12, no: 13, not_known: 14 },
		...over
	};
}

// A moment at local noon, so the day is the same in every zone the
// test runs in.
const NOON = new Date(2026, 11, 4, 12, 0).getTime() / 1000;

describe('a trust', () => {
	it('names the checks it knows, and shows the rest as they are', () => {
		expect(checkLabel('dub_same_as_sub')).toBe(m.diagnostics_sources_check_dub());
		expect(checkLabel('length')).toBe(m.diagnostics_sources_check_length());
		expect(checkLabel('a_new_check')).toBe('a_new_check');
	});

	it('is trusted, checked, or trusted and checked here once this install caught the source', () => {
		expect(trustState(source(), trust(), true)).toBe(m.diagnostics_sources_state_trusted());
		expect(trustState(source(), trust({ standing: 'checked' }), true)).toBe(
			m.diagnostics_sources_state_checked()
		);
		const caught = source({
			self_check: {
				seen: 1,
				sampled: 1,
				clean: 0,
				unknown: 0,
				hits: [],
				full_check_since: NOON
			}
		});
		expect(trustState(caught, trust(), true)).toBe(m.diagnostics_sources_state_local());
		expect(trustState(source(), trust(), false)).toBe(m.diagnostics_sources_state_local());
		expect(trustState(caught, trust({ check: 'length' }), true)).toBe(
			m.diagnostics_sources_state_trusted()
		);
	});

	it('gives its last good day and days left, plainly expired past it, and no gate when checked', () => {
		expect(gateText(trust())).toBe('2027-03-06');
		expect(daysLeftText(trust())).toBe('82');
		const expired = trust({ days_left: -3, expired: true });
		expect(daysLeftText(expired)).toBe(m.diagnostics_sources_expired());
		const checked = trust({ standing: 'checked', good_through: undefined, days_left: undefined });
		expect(gateText(checked)).toBe(m.diagnostics_sources_no_gate());
		expect(daysLeftText(checked)).toBe('');
	});

	it('a line dated after today fails the gate now, whatever day three months on is', () => {
		const ahead = trust({
			measured_on: '2027-01-20',
			good_through: '2027-04-20',
			days_left: 127,
			expired: true
		});
		expect(gateText(ahead)).toBe(m.diagnostics_sources_dated_ahead());
		expect(daysLeftText(ahead)).toBe(m.diagnostics_sources_expired());
	});
});

describe("a source's standing", () => {
	const clock = (secs: number) => `at ${secs}`;

	it('answers, or does not since a time, or cannot be used on this build', () => {
		expect(standingText(source(), clock)).toBe(m.diagnostics_sources_reachable());
		expect(standingText(source({ reachable: false, since: 60 }), clock)).toBe(
			m.diagnostics_sources_unreachable({ time: 'at 60' })
		);
		expect(standingText(source({ reachable: false }), clock)).toBe(
			m.diagnostics_sources_unreachable({ time: 'at 0' })
		);
		expect(standingText(source({ usable_here: false, reachable: false }), clock)).toBe(
			m.diagnostics_sources_not_here()
		);
	});

	it("the order's own trust is trusted or checked, as it declares", () => {
		expect(orderTrustState(trust())).toBe(m.diagnostics_sources_state_trusted());
		expect(orderTrustState(trust({ standing: 'checked' }))).toBe(
			m.diagnostics_sources_state_checked()
		);
	});
});

describe('the counts', () => {
	it('lists every count, the dub check with every count of the self-check', () => {
		const row = source({
			self_check: { seen: 30, sampled: 2, clean: 1, unknown: 4, hits: [] }
		});
		expect(dubLines(row)).toEqual([
			[m.diagnostics_sources_dub_multi(), 1],
			[m.diagnostics_sources_dub_multi_none(), 2],
			[m.diagnostics_sources_dub_real(), 3],
			[m.diagnostics_sources_dub_same(), 4],
			[m.diagnostics_sources_dub_unknown(), 5],
			[m.diagnostics_sources_dub_on_trust(), 6],
			[m.diagnostics_sources_dub_seen(), 30],
			[m.diagnostics_sources_dub_samples(), 2],
			[m.diagnostics_sources_dub_clean(), 1],
			[m.diagnostics_sources_dub_check_unknown(), 4],
			[m.diagnostics_sources_dub_hits(), 0]
		]);
		expect(dubLines(source()).length).toBe(6);
		expect(lengthLines(row)).toEqual([
			[m.diagnostics_sources_length_near(), 7],
			[m.diagnostics_sources_length_far_confirmed(), 8],
			[m.diagnostics_sources_length_far_lost(), 9],
			[m.diagnostics_sources_length_far_alone(), 10],
			[m.diagnostics_sources_length_none(), 11]
		]);
		expect(cardLines(row)).toEqual([
			[m.diagnostics_sources_cards_yes(), 12],
			[m.diagnostics_sources_cards_no(), 13],
			[m.diagnostics_sources_cards_unknown(), 14]
		]);
	});
});

describe("the self-check's record", () => {
	it('lists each hit with its date, show and episode, and since when the full check runs', () => {
		const hit = { at: NOON, kitsu_id: '1', title: 'A Show', episode: '3' };
		expect(hitText(hit)).toBe(
			m.diagnostics_sources_dub_hit({ date: dayOf(NOON), show: 'A Show', episode: '3' })
		);
		const row = source({
			self_check: {
				seen: 1,
				sampled: 1,
				clean: 0,
				unknown: 0,
				hits: [hit],
				full_check_since: NOON
			}
		});
		expect(selfCheckLines(row, true, 20)).toEqual([
			hitText(hit),
			m.diagnostics_sources_dub_full_since({ date: dayOf(NOON) })
		]);
	});

	it('shows a full check since 0 as since a moment unknown', () => {
		const row = source({
			self_check: { seen: 0, sampled: 0, clean: 0, unknown: 0, hits: [], full_check_since: 0 }
		});
		expect(selfCheckLines(row, true, 20)).toEqual([m.diagnostics_sources_dub_full_since_unknown()]);
	});

	it('shows a recheck as how many of how many', () => {
		const row = source({
			self_check: { seen: 9, sampled: 9, clean: 7, unknown: 0, hits: [], rechecking: 7 }
		});
		expect(selfCheckLines(row, true, 20)).toEqual([
			m.diagnostics_sources_dub_rechecking({ n: 7, total: 20 })
		]);
	});

	it('says nothing of a source with no entry, but every source is under the full check while the record cannot be read', () => {
		expect(selfCheckLines(source(), true, 20)).toEqual([]);
		expect(selfCheckLines(source(), false, 20)).toEqual([
			m.diagnostics_sources_dub_full_since_unknown()
		]);
	});

	it('gives a day as year, month and day', () => {
		expect(dayOf(NOON)).toBe('2026-12-04');
	});
});

describe('why a show was not asked by number', () => {
	const unasked = (over: Partial<Unasked>): Unasked => ({
		kitsu_id: '1',
		title: 'A Show',
		why: 'no_number',
		at: NOON,
		...over
	});
	it('says each reason', () => {
		expect(whyText(unasked({}))).toBe(
			m.diagnostics_sources_by_number_row({
				show: 'A Show',
				reason: m.diagnostics_sources_why_no_number()
			})
		);
		expect(whyText(unasked({ why: 'unexplained' }))).toBe(
			m.diagnostics_sources_by_number_row({
				show: 'A Show',
				reason: m.diagnostics_sources_why_unexplained()
			})
		);
		expect(whyText(unasked({ why: 'outside_share', episode: 14 }))).toBe(
			m.diagnostics_sources_by_number_row({
				show: 'A Show',
				reason: m.diagnostics_sources_why_outside_share({ episode: 14 })
			})
		);
	});
});

describe('reading the section', () => {
	const told: SourcesDiagnostics = {
		sources: [source()],
		order: [],
		self_check_readable: true,
		recheck_of: 20,
		unasked: []
	};
	it('is ready with what it was told, or failed', async () => {
		expect(await readDiagnostics(async () => told)).toEqual({ kind: 'ready', told });
		expect(
			await readDiagnostics(async () => {
				throw new Error('down');
			})
		).toEqual({ kind: 'failed' });
	});
});
