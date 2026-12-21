/**
 * A press of Start download in the dialog.
 *
 * It starts the download at once, or waits first for what the page has
 * not read yet ($lib/download/start-wait), the dialog busy meanwhile. A
 * wait that ends too late starts nothing, and the dialog says so and
 * stays. A press dropped meanwhile (Cancel, the dialog closed) starts
 * nothing and says nothing.
 *
 * The episodes are the ones pressed. All, and a range left as the dialog
 * filled it, go by the count of the listing, which the wait can bring
 * afresh: they are read once it is over.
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
}

export interface StartPressDialog {
	choice: () => StartChoice;
	/** What a press made now waits for; null when nothing is out. */
	wait: (counted: boolean) => Promise<SettingsWait> | null;
	/** Show the dialog busy while a press waits, and let it go. */
	hold: (busy: boolean) => void;
	/** Say the last press could not be answered, or take that back. */
	unchecked: (say: boolean) => void;
	/** Start the download of `episode`, and close. */
	start: (episode: string) => void;
}

export interface StartPress {
	/** A press. Nothing while an earlier one waits. */
	press: () => Promise<void>;
	/** Drop the press waiting, and what the last one said. */
	drop: () => void;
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
		dialog.unchecked(false);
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
		if (came === 'late') dialog.unchecked(true);
		return came === 'in';
	};

	return {
		drop,
		press: async () => {
			if (waiting) return;
			drop();
			const pressed = dialog.choice();
			const counted = pressed.mode === 'all' || (pressed.mode === 'range' && !pressed.typed);
			const wait = dialog.wait(counted);
			if (wait && !(await wentOn(wait))) return;
			const now = dialog.choice();
			// All with no count, or whose count went while it waited: how
			// many episodes it would be is not known.
			if (pressed.mode === 'all' && (now.mode !== 'all' || !now.maxEpisode)) {
				dialog.unchecked(true);
				return;
			}
			dialog.start(counted ? now.episode : pressed.episode);
		}
	};
}
