/**
 * Diagnostics' "Streaming sources" section
 * (`$lib/sources/SourcesDiagnostics.svelte` draws it): the one place in
 * the app that names sources, their checks and their sites. What the
 * backend tells it (`GET /api/sources/diagnostics`) is turned into lines
 * here, a trust row's words in `$lib/sources/trust-view` (re-exported
 * here), the component only laying them out.
 */

import type { SelfCheckHit, SourceDiagnostics, SourcesDiagnostics, Unasked } from '$lib/api';
import { m } from '$lib/paraglide/messages';

export { checkLabel, daysLeftText, gateText, orderTrustState, trustState } from './trust-view';

/** One count: its label and its value. */
export type Line = [string, number];

/** The section, as read. */
export type DiagnosticsState =
	| { kind: 'loading' }
	| { kind: 'failed' }
	| { kind: 'ready'; told: SourcesDiagnostics };

/** The source's standing, its time given by `clock`. A source this
 *  build cannot make is never asked: it has no health, and says so. */
export function standingText(row: SourceDiagnostics, clock: (secs: number) => string): string {
	if (!row.usable_here) return m.diagnostics_sources_not_here();
	return row.reachable
		? m.diagnostics_sources_reachable()
		: m.diagnostics_sources_unreachable({ time: clock(row.since ?? 0) });
}

/** What the dub check found, with the self-check's counts where the
 *  source has an entry in its record. */
export function dubLines(row: SourceDiagnostics): Line[] {
	const lines: Line[] = [
		[m.diagnostics_sources_dub_multi(), row.dub.tracks_with_dub],
		[m.diagnostics_sources_dub_multi_none(), row.dub.tracks_no_dub],
		[m.diagnostics_sources_dub_real(), row.dub.real],
		[m.diagnostics_sources_dub_same(), row.dub.same_as_sub],
		[m.diagnostics_sources_dub_unknown(), row.dub.unknown],
		[m.diagnostics_sources_dub_on_trust(), row.dub.on_trust]
	];
	if (row.self_check) {
		const record = row.self_check;
		lines.push(
			[m.diagnostics_sources_dub_seen(), record.seen],
			[m.diagnostics_sources_dub_samples(), record.sampled],
			[m.diagnostics_sources_dub_clean(), record.clean],
			[m.diagnostics_sources_dub_check_unknown(), record.unknown],
			[m.diagnostics_sources_dub_hits(), record.hits.length]
		);
	}
	return lines;
}

/** What the length check found. */
export function lengthLines(row: SourceDiagnostics): Line[] {
	return [
		[m.diagnostics_sources_length_near(), row.length.near],
		[m.diagnostics_sources_length_far_confirmed(), row.length.far_confirmed],
		[m.diagnostics_sources_length_far_lost(), row.length.far_lost],
		[m.diagnostics_sources_length_far_alone(), row.length.far_alone],
		[m.diagnostics_sources_length_none(), row.length.no_kitsu_length]
	];
}

/** What card checks heard. */
export function cardLines(row: SourceDiagnostics): Line[] {
	return [
		[m.diagnostics_sources_cards_yes(), row.cards.yes],
		[m.diagnostics_sources_cards_no(), row.cards.no],
		[m.diagnostics_sources_cards_unknown(), row.cards.not_known]
	];
}

/** `secs` (since 1970-01-01) as this computer's day, `YYYY-MM-DD`. */
export function dayOf(secs: number): string {
	const d = new Date(secs * 1000);
	const two = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
}

/** A self-check hit: its date, show and episode. */
export function hitText(hit: SelfCheckHit): string {
	return m.diagnostics_sources_dub_hit({
		date: dayOf(hit.at),
		show: hit.title,
		episode: hit.episode
	});
}

/** What the self-check's record says of `row`: each hit, since when
 *  the full check runs, and a recheck's progress against `total`.
 *  While the record cannot be read, every source is under the full
 *  check since a moment unknown. */
export function selfCheckLines(row: SourceDiagnostics, readable: boolean, total: number): string[] {
	if (!readable) return [m.diagnostics_sources_dub_full_since_unknown()];
	const entry = row.self_check;
	if (!entry) return [];
	const lines = entry.hits.map(hitText);
	if (entry.full_check_since !== undefined) {
		lines.push(
			entry.full_check_since === 0
				? m.diagnostics_sources_dub_full_since_unknown()
				: m.diagnostics_sources_dub_full_since({ date: dayOf(entry.full_check_since) })
		);
	}
	if (entry.rechecking !== undefined) {
		lines.push(m.diagnostics_sources_dub_rechecking({ n: entry.rechecking, total }));
	}
	return lines;
}

/** A show not asked by number, and why. */
export function whyText(unasked: Unasked): string {
	const reason =
		unasked.why === 'no_number'
			? m.diagnostics_sources_why_no_number()
			: unasked.why === 'unexplained'
				? m.diagnostics_sources_why_unexplained()
				: m.diagnostics_sources_why_outside_share({ episode: unasked.episode ?? '' });
	return m.diagnostics_sources_by_number_row({ show: unasked.title, reason });
}

/** The section's read: what it was told, or that it failed. */
export async function readDiagnostics(
	read: () => Promise<SourcesDiagnostics>
): Promise<DiagnosticsState> {
	try {
		return { kind: 'ready', told: await read() };
	} catch {
		return { kind: 'failed' };
	}
}
