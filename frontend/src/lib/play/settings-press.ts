/**
 * A press that needs the settings: Play, an episode tile, Next, Reload,
 * Start download. A show with no Sub or Dub of its own plays in the
 * Settings default, unless the player's session was switched or started
 * in a known one, and a page can be pressed before its settings have
 * arrived. Acting then would play Sub to a viewer whose default is Dub.
 *
 * Such a press waits for the page's one settings read, looking busy,
 * for as long as a Continue click on Home does
 * ($lib/history/resume-waits). Settings that have not come by then end
 * the press: it does nothing and says so, and settings that come later
 * do not bring it back. A viewer who left ends it too, and the page they
 * are on is not held for it. A press made after they came acts at once. A
 * read that failed is an answer too: the page goes on with what it
 * makes of settings it could not read.
 *
 * The page is an adapter: it hands in its busy look, its claim on the
 * visit and its notice.
 */

import { tick } from 'svelte';
import { settingsInTime } from '$lib/history/resume-waits';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface SettingsPressPage {
	/** Whether the page is held by another press, a play or a check: a
	 *  press then starts no wait. */
	busy: () => boolean;
	/** Show the page busy while a press waits, and let it go. */
	hold: (busy: boolean) => void;
	/** Claim the visit for a press starting now: whether the viewer is
	 *  still on it ($lib/navigation/claims). */
	claim: () => () => boolean;
	/** Say the press gave up. */
	gaveUp: () => void;
}

/** What came of a wait: the settings are in (or their read failed),
 *  they did not come in time, or the viewer left. */
export type SettingsWait = 'in' | 'late' | 'left';

export interface SettingsPress {
	/** The page's settings read, once it is asked. Settles once the
	 *  page has taken the answer, or its failure. A wait begun before
	 *  the page asks waits for it, within the same five seconds. */
	follow: (read: Promise<unknown>) => void;
	/** Whether the read has settled, either way. */
	readonly settled: boolean;
	/** The wait of a press made now, or null when there is nothing to
	 *  wait for. Holds nothing and says nothing: for a dialog, which has
	 *  its own busy look and notice. */
	wait: () => Promise<SettingsWait> | null;
	/** Run `act` for a press made now: at once when what it needs is
	 *  known without them (`known`: the show's own Sub or Dub, the one
	 *  the player's session was switched or started in, an audio the
	 *  press names itself, or the subtitles the player's address says the
	 *  episode fell back to) or the settings are in, and once they are
	 *  otherwise. `late` puts back what the
	 *  press took, before the press says it gave up. Never rejects. */
	run: (known: boolean, act: () => unknown, late?: () => void) => Promise<void>;
}

const nothing = () => {};
/** How often a wait looks whether the viewer has left. */
const LEAVE_SLICE_MS = 100;

export function createSettingsPress(page: SettingsPressPage): SettingsPress {
	let settled = false;
	// Settles once the read the page asks for has: a wait begun before
	// the page asks waits for that read, not for one that never comes.
	let followed: () => void = nothing;
	const read = new Promise<true>((resolve) => (followed = () => resolve(true)));

	const waited = async (here: () => boolean): Promise<SettingsWait> => {
		const asked = settingsInTime({ getSettings: () => read })();
		let came: true | null | undefined;
		void asked.then((c) => (came = c));
		while (came === undefined && here()) {
			await Promise.race([asked, new Promise((r) => setTimeout(r, LEAVE_SLICE_MS))]);
		}
		// What the page works out from its settings, the source's listing
		// in the audio they name among it, has followed them.
		await tick();
		if (!here()) return 'left';
		return came ? 'in' : 'late';
	};

	const pressed = async (act: () => unknown, late: () => void) => {
		if (page.busy()) return;
		const here = page.claim();
		let came: SettingsWait;
		page.hold(true);
		try {
			came = await waited(here);
		} finally {
			page.hold(false);
		}
		if (came === 'in') return void (await act());
		if (came === 'left') return;
		late();
		page.gaveUp();
	};

	return {
		follow: (asked) => {
			void asked.then(nothing, nothing).then(() => {
				settled = true;
				followed();
			});
		},
		get settled() {
			return settled;
		},
		wait: () => (settled ? null : waited(page.claim())),
		run: (known, act, late = nothing) =>
			settleOnThrow('a press that needs the settings could not go on', () =>
				known || settled ? act() : pressed(act, late)
			)
	};
}
