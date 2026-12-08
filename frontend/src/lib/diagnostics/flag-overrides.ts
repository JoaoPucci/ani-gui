/**
 * What the Debug page shows of the flag overrides: every declared flag
 * with a three-way choice, Off, Default and On, what Default gives
 * right now and where that comes from, and whether a saved choice is
 * waiting for the next launch (`GET /api/flags/overrides`,
 * backend/src/flags/overrides.rs). The backend applies overrides once,
 * when the app starts, so a choice saved here changes nothing until
 * then.
 *
 * Only a build with the backend's `flag-overrides` feature has the
 * route. A release answers 404, and the panel is not shown: the
 * backend is the one place that says whether overrides exist.
 */

import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { isListOf, isRecord } from './answer-shape';
import { originLabel } from './hero-walk';

/** The three choices, in the order the panel offers them. */
export type FlagChoice = 'off' | 'default' | 'on';
export const FLAG_CHOICES: readonly FlagChoice[] = ['off', 'default', 'on'];

/** Where the page's read of the overrides stands. `absent` is a build
 *  without them, or a backend that could not answer: no panel. */
export type FlagOverridesState =
	| { kind: 'loading' }
	| { kind: 'absent' }
	| { kind: 'read'; view: FlagOverridesView };

/** Read the overrides; absent when the backend has none to read (a
 *  404, or no answer), or answers with no list of flags, which it
 *  never sends. */
export async function readFlagOverrides(
	read: () => Promise<FlagOverridesView>
): Promise<FlagOverridesState> {
	try {
		const view: unknown = await read();
		return isFlagsView(view) ? { kind: 'read', view } : { kind: 'absent' };
	} catch {
		return { kind: 'absent' };
	}
}

/** Whether `view` is the overrides view as the panel reads it: its
 *  list of flags, each a row with its name (the list's key)
 *  ($lib/diagnostics/answer-shape). */
export function isFlagsView(view: unknown): view is FlagOverridesView {
	return isRecord(view) && isListOf(view.flags, (f) => isRecord(f) && typeof f.name === 'string');
}

/** The choice a row's saved override makes. */
export function choiceOf(row: FlagOverrideRow): FlagChoice {
	return row.saved === null ? 'default' : row.saved ? 'on' : 'off';
}

/** The override a choice saves: `null` for Default. */
export function valueOf(choice: FlagChoice): boolean | null {
	return choice === 'default' ? null : choice === 'on';
}

const CHOICE: Record<FlagChoice, () => string> = {
	off: m.diagnostics_flag_overrides_off,
	default: m.diagnostics_flag_overrides_default,
	on: m.diagnostics_flag_overrides_on
};

/** A choice, in words. */
export function choiceLabel(choice: FlagChoice): string {
	return CHOICE[choice]();
}

const state = (on: boolean) =>
	on ? m.diagnostics_hero_walk_flag_on() : m.diagnostics_hero_walk_flag_off();

/** What Default gives this launch, and where that came from, in words. */
export function defaultLine(row: FlagOverrideRow): string {
	return m.diagnostics_flag_overrides_default_is({
		state: state(row.base),
		origin: originLabel(row.base_origin)
	});
}

/** The flag's value this launch, and where it came from, in words. */
export function launchLine(row: FlagOverrideRow): string {
	return m.diagnostics_flag_overrides_now({
		state: state(row.value),
		origin: originLabel(row.origin)
	});
}

/** Whether the saved choice differs from the one this launch applied:
 *  it waits for the next start. */
export function waitsForRestart(row: FlagOverrideRow): boolean {
	return row.saved !== row.launch;
}
