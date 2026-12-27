/**
 * A press of Start download in the dialog.
 *
 * It starts the download at once, or waits first for what the page has
 * not read yet ($lib/download/start-wait), the dialog busy meanwhile. A
 * wait that ends too late starts nothing, and the dialog says so and
 * stays. A press dropped meanwhile (Cancel, the dialog closed) starts
 * nothing and says nothing.
 *
 * All and a range go by the count the dialog holds, which the wait can
 * bring afresh with the listing:
 * - All is every episode counted once the wait is over, and starts
 *   nothing when there is no count;
 * - a range the viewer typed starts as typed, or not at all when the
 *   dialog then says it is wrong;
 * - a range left as the dialog filled it starts the episodes that were
 *   shown, as far as the count now goes, and nothing when the count it
 *   was filled from has gone, or is none.
 */

import type { SettingsWait } from '$lib/play/settings-press';
import type { EpisodeMode } from './episode-choice';

/** What the dialog has chosen, as it reads it now. */
export interface StartChoice {
	mode: EpisodeMode;
	/** The episodes that names: "5" or "5-12". */
	episode: string;
	/** Whether the range in the inputs is one the viewer typed. */
	typed: boolean;
	/** The last episode it may offer, null while no count is known. */
	maxEpisode: number | null;
	/** Whether the dialog says the range in the inputs is wrong. */
	refused: boolean;
	/** Whether the dialog says the show is not there in the audio, in
	 *  place of All and Range: nothing of theirs starts, and the dialog
	 *  has said why. */
	none?: boolean;
}

/** Why a press started nothing: how many episodes there are is not
 *  known (`unchecked`), or the settings did not come in time
 *  (`settings`). */
export type StartNotice = 'unchecked' | 'settings';

export interface StartPressDialog {
	choice: () => StartChoice;
	/** What a press made now waits for, `counted` when it goes by the
	 *  listing; null when nothing is out. */
	wait: (counted: boolean) => Promise<SettingsWait> | null;
	/** Show the dialog busy while a press waits, and let it go. */
	hold: (busy: boolean) => void;
	/** Say why the last press started nothing, or take that back
	 *  (null). */
	said: (notice: StartNotice | null) => void;
	/** Start the download of `episode`, and close. */
	start: (episode: string) => void;
}

export interface StartPress {
	/** A press. Nothing while an earlier one waits. */
	press: () => Promise<void>;
	/** Drop the press waiting, and what the last one said. */
	drop: () => void;
}

/** The episodes a press of `pressed` starts in a dialog that now reads
 *  `now`; `'unchecked'` when how many there are is not known, null when
 *  the dialog says what is wrong. */
function episodesOf(pressed: StartChoice, now: StartChoice): string | 'unchecked' | null {
	if (pressed.mode === 'this') return pressed.episode;
	if (now.none) return null;
	if (pressed.mode === 'all') {
		return now.mode === 'all' && now.maxEpisode ? now.episode : 'unchecked';
	}
	if (pressed.typed) return now.refused ? null : pressed.episode;
	if (now.maxEpisode === 0 || (pressed.maxEpisode && !now.maxEpisode)) return 'unchecked';
	return upTo(pressed.episode, now.maxEpisode);
}

/** "from-to", ending at `last` at the latest. */
function upTo(range: string, last: number | null): string {
	const [from, to = from] = range.split('-').map(Number);
	const end = Math.min(to, last ?? to);
	return from >= end ? String(end) : `${from}-${end}`;
}

export function startPress(dialog: StartPressDialog): StartPress {
	// Advances with each press and each drop: a wait whose press is no
	// longer the last starts nothing.
	let presses = 0;
	let waiting = false;

	const drop = () => {
		presses += 1;
		waiting = false;
		dialog.hold(false);
		dialog.said(null);
	};

	/** Whether the press goes on once what it waits for is over. */
	const wentOn = async (wait: Promise<SettingsWait>): Promise<boolean> => {
		const press = presses;
		waiting = true;
		dialog.hold(true);
		const came = await wait;
		if (press !== presses) return false;
		waiting = false;
		dialog.hold(false);
		if (came === 'late') dialog.said('unchecked');
		return came === 'in';
	};

	return {
		drop,
		press: async () => {
			if (waiting) return;
			drop();
			const pressed = dialog.choice();
			const wait = dialog.wait(pressed.mode !== 'this');
			if (wait && !(await wentOn(wait))) return;
			const episodes = episodesOf(pressed, dialog.choice());
			if (episodes === 'unchecked') dialog.said('unchecked');
			else if (episodes !== null) dialog.start(episodes);
		}
	};
}
