/**
 * An episode with no dub, met by a switch in the player.
 *
 * With the video sources' switch on, a dub play nobody can serve fails
 * with `no_dub` ($lib/play/failure-kind): the episode is there in the
 * original audio. What the player does depends on who asked:
 *
 * - **Auto-play** plays the episode with subtitles at once, and the
 *   slip under the player says so (`dub-caught`'s `not_found`). It
 *   stays until hidden, and waits out fullscreen.
 * - **A step the viewer took** (Next, Previous, an episode card) is
 *   told the episode has no dub, with one click to watch it with
 *   subtitles.
 * - **"Look for the dub"** handles its own answer
 *   ($lib/play/dub-caught `lookForDub`): its plays are quiet.
 *
 * The viewer's dub preference is never touched: the next episode asks
 * for the dub again. With the switch off a `no_dub` is never answered,
 * and any failure is the failure overlay, as released.
 */

import { m } from '$lib/paraglide/messages';
import { isNoDub } from './failure-kind';

/** What the no-dub notice says: its headline, and its body, which
 *  says the dub stays on for later episodes. A show of one video
 *  (`single`) has no later episode, so its notice is the headline
 *  alone, naming no episode. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- read once the copy tells a film apart
export function dubNoneCopy(single: boolean): { headline: string; body: string | null } {
	return { headline: m.play_dub_none_headline(), body: m.play_dub_none_body() };
}

/** Who asked for a switch, and in which audio. */
export interface SwitchAsked {
	/** Auto-play asked, at the end of an episode. */
	automatic?: boolean;
	/** "Look for the dub" asked: it reads the failure itself. */
	quiet?: boolean;
	/** The audio asked for. */
	mode: 'sub' | 'dub';
	/** The video sources' switch. */
	sourcesOn: boolean;
}

/** What a failed switch shows: the failure overlay; the episode's
 *  missing dub, with one click to the subtitles; or nothing, because
 *  the subtitles follow at once or the caller reads the failure. */
export type FailedSwitchShows = 'failure' | 'no-dub' | 'nothing';

/** Whether a switch failed for a missing dub the player answers. */
function noDub(error: unknown, asked: SwitchAsked): boolean {
	return asked.sourcesOn && asked.mode === 'dub' && isNoDub(error);
}

/** What a switch that failed with `error` shows. */
export function failedSwitchShows(error: unknown, asked: SwitchAsked): FailedSwitchShows {
	if (asked.quiet === true) return 'nothing';
	if (!noDub(error, asked)) return 'failure';
	return asked.automatic === true ? 'nothing' : 'no-dub';
}

/** Whether the episode is played with subtitles at once, after its
 *  switch failed with `error`: auto-play met an episode with no dub. */
export function subtitlesFollow(error: unknown, asked: SwitchAsked): boolean {
	return asked.quiet !== true && asked.automatic === true && noDub(error, asked);
}

/** What a switch is asked with beyond its episode: who asked, and the
 *  audio when it is not the page's. */
export type SwitchAsk = Partial<Pick<SwitchAsked, 'automatic' | 'quiet' | 'mode'>>;

/** How a switch ended: played, declined or abandoned before anything
 *  played, or failed with the error the play answered. */
export type SwitchEnd =
	| { kind: 'played' }
	| { kind: 'skipped' }
	| { kind: 'failed'; error: unknown; asked: SwitchAsked };

export const PLAYED: SwitchEnd = { kind: 'played' };
export const SKIPPED: SwitchEnd = { kind: 'skipped' };
