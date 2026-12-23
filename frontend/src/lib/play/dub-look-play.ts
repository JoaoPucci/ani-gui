/**
 * The play "Look for the dub" makes ($lib/play/dub-caught `lookForDub`,
 * its `play`), as the player makes it: the episode on screen again in
 * the audio asked, at the moment the look started, quietly. Split from
 * the play page so the sequence is tested on its own; the page hands in
 * its switch and its recovery resume.
 */

import type { LookForDub } from './dub-caught';
import type { Holds, ServedFile } from './file-place';
import type { SwitchAsk, SwitchEnd } from './no-dub';
import { recoveryPoint } from './recovery-place';

/** What the look's play takes from the page. */
export interface LookPlayDeps {
	/** The episode on screen, and what its file holds, as its session
	 *  said. */
	episode: number;
	served: ServedFile;
	/** Keep `seconds` into the file (`holds`, what it holds) for the
	 *  stream the switch brings to resume at. */
	capture: (seconds: number, holds?: Holds) => void;
	/** A switch to the episode, asked with `place` and `ask`. Never
	 *  rejects. */
	switchTo: (place: number | undefined, ask: SwitchAsk) => Promise<SwitchEnd>;
}

/** The look's play: the moment it resumes at kept as a recovery's is
 *  (in a file that holds a later episode too, the play is asked with the
 *  episode the moment is in, $lib/play/recovery-place), then a quiet
 *  switch in `mode`. It rejects with the play's error when the switch
 *  failed, and with an error of its own when it played nothing. */
export function lookPlay(deps: LookPlayDeps): LookForDub['play'] {
	return async (mode, at) => {
		const from = recoveryPoint(deps.episode, at, deps.served);
		deps.capture(from.point.seconds, from.point.holds);
		const end = await deps.switchTo(from.place, { mode, quiet: true });
		if (end.kind === 'failed') throw end.error;
		if (end.kind !== 'played') throw new Error('not played');
	};
}
