/**
 * What Settings' "Streaming sources" list says aloud, in its live
 * region (`$lib/sources/SourceList.svelte`), from what its control
 * last said (`$lib/sources/settings-list`).
 */

import { m } from '$lib/paraglide/messages';
import type { Said, Told } from './settings-list';

/** What one check found of one source, in words. */
function toldText(told: Told): string {
	const name = told.name;
	if (told.kind === 'reachable') return m.settings_sources_check_said_reachable({ name });
	if (told.kind === 'unreachable') return m.settings_sources_check_said_unreachable({ name });
	return m.settings_sources_check_said_unchecked({ name });
}

/** The live region's words for `said`. A live region speaks when its
 *  words change: every other time carries a zero-width space, so the
 *  same words said twice are said again. */
export function saidText(said: Said | null): string {
	if (!said) return '';
	const again = said.n % 2 === 0 ? '​' : '';
	if (said.kind === 'locked') return m.settings_sources_locked() + again;
	if (said.kind === 'all') return said.told.map(toldText).join(' ') + again;
	return toldText(said) + again;
}
