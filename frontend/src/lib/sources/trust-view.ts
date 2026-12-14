/**
 * The words of one trust row on Diagnostics' "Streaming sources"
 * section: the check it is for, its state, and where the release gate
 * stands with it. `$lib/sources/diagnostics-view` gives the rest of the
 * section's lines.
 */

import type { SourceDiagnostics, TrustRow } from '$lib/api';
import { m } from '$lib/paraglide/messages';

/** The check a trust is for. A check this build has no words for is
 *  shown under the name the listing gives it. */
export function checkLabel(check: string): string {
	if (check === 'dub_same_as_sub') return m.diagnostics_sources_check_dub();
	if (check === 'length') return m.diagnostics_sources_check_length();
	return check;
}

/** The state of the order's own trust: trusted or checked, as it
 *  declares it. */
export function orderTrustState(trust: TrustRow): string {
	return trust.standing === 'trusted'
		? m.diagnostics_sources_state_trusted()
		: m.diagnostics_sources_state_checked();
}

/** The trust's state: trusted, checked, or, for a trusted dub check,
 *  checked here all the same once this install caught the source, or
 *  while the self-check's record cannot be read. */
export function trustState(row: SourceDiagnostics, trust: TrustRow, readable: boolean): string {
	if (trust.standing !== 'trusted') return m.diagnostics_sources_state_checked();
	const caught = !readable || row.self_check?.full_check_since !== undefined;
	return trust.check === 'dub_same_as_sub' && caught
		? m.diagnostics_sources_state_local()
		: m.diagnostics_sources_state_trusted();
}

/** The last day the release gate passes the trust; a checked one has
 *  no gate. A line the gate refuses before that day was dated after
 *  today, and says so. */
export function gateText(trust: TrustRow): string {
	if (trust.good_through === undefined) return m.diagnostics_sources_no_gate();
	const datedAhead = trust.expired && (trust.days_left ?? -1) >= 0;
	return datedAhead ? m.diagnostics_sources_dated_ahead() : trust.good_through;
}

/** The days left to that day, or, past it, plainly expired. */
export function daysLeftText(trust: TrustRow): string {
	if (trust.expired) return m.diagnostics_sources_expired();
	return trust.days_left === undefined ? '' : String(trust.days_left);
}
