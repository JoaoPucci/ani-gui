/**
 * The lifecycle of "Switch to it now" on the player: what happens
 * around the switch itself ($lib/play/switch-show.ts).
 *
 * One switch at a time, and none while another play of the page holds
 * the switch lock. Where playback stands is taken first — the point,
 * whether it was playing, the speed — and the video is paused for the
 * between-episodes band. The pick plays in its own Sub or Dub, or the
 * session's when it has none stored ($lib/history/carry-audio.ts), and
 * that audio, when it is known, is handed to the next player of the pick
 * ($lib/play/switch-audio.ts) before the switch runs; whatever the
 * switch did, nothing is left carried once it is over, since the pick's
 * player took it as it mounted. A switch that failed — one whose own
 * effects threw among them — says so, and the
 * episode on screen goes on as it was: playing again if it was playing.
 * One abandoned — the viewer left — does neither, and so does one that
 * threw once the viewer had left: the player is claimed as the switch
 * runs, and the switch gets that claim.
 *
 * The page is an adapter: it hands in the video, the lock, the audio
 * stores and the switch with its own effects.
 */

import type { KitsuAnimeRef, VersionKind } from '$lib/api';
import type { AudioMode } from './audio-choice';
import type { SwitchOutcome, SwitchRequest } from './switch-show';
import { settleOnThrow } from '$lib/settle-on-throw';
import { newPickRun, settleSteps, trackedDeps } from './pick-switch-settle';

/** The show picked for the card, while the player still plays the one
 *  before. */
export interface Pick {
	id: string;
	title: string;
	show: KitsuAnimeRef;
}

/** Where playback stands as the switch begins. */
export interface Playback {
	at: number;
	playing: boolean;
	rate: number;
}

export interface PickSwitchDeps {
	/** Whether a switch, or another play of the page, holds the lock. */
	busy: () => boolean;
	setBusy: (busy: boolean) => void;
	playback: () => Playback;
	pause: () => void;
	/** Play the episode on screen again. */
	resume: () => void;
	/** The pick's own stored Sub or Dub, if any. */
	storedAudio: (showId: string) => AudioMode | undefined;
	/** The Sub or Dub the session plays in, when it is known: the show's
	 *  own, the one it was switched in, the one it was started in, or the
	 *  Settings value. Null when none of these is known. */
	knownAudio: () => AudioMode | null;
	carryAudio: (showId: string, audio: AudioMode) => void;
	takeAudio: (showId: string) => void;
	/** The version remembered for the pick, and the captions for a play
	 *  of it in `mode`. */
	choices: (showId: string, mode: AudioMode) => { version?: VersionKind; caption?: string };
	/** The episode playing, and the card row the session is for. */
	episode: () => number;
	row: () => string | null;
	/** Claim the player for this switch: whether the viewer is still on
	 *  it. Claimed once, as the switch runs, never by a click the lock
	 *  turns away (that would outdate the play holding it). */
	claim: () => () => boolean;
	/** The switch itself, with the page's effects, while `here` holds. */
	run: (req: SwitchRequest, here: () => boolean) => Promise<SwitchOutcome>;
	/** Say the switch to `pick` failed. */
	failed: (pick: Pick) => void;
}

/** Switch to `pick`; what came of it, or `skipped` when there was no
 *  pick or the lock was held.
 *
 *  The player holds no promise of the switch: a step around it that
 *  throws frees the lock and hands the audio back if the switch still
 *  holds them, and says the switch failed and plays on — unless the
 *  switch went through, was left, or already said so — logged once
 *  ($lib/play/pick-switch-settle). */
export async function switchToPick(
	pick: Pick | null,
	deps: PickSwitchDeps
): Promise<SwitchOutcome | 'skipped'> {
	if (!pick) return 'skipped';
	const run = newPickRun();
	let result: SwitchOutcome | 'skipped' = 'failed';
	await settleOnThrow(
		'pick switch: the switch could not be settled',
		async () => {
			result = await switched(pick, trackedDeps(deps, run));
		},
		...settleSteps(pick, deps, run, (outcome) => (result = outcome))
	);
	return result;
}

async function switched(pick: Pick, deps: PickSwitchDeps): Promise<SwitchOutcome | 'skipped'> {
	if (deps.busy()) return 'skipped';
	const playback = deps.playback();
	deps.pause();
	// With none known it plays in Sub, which is no one's choice: the
	// pick's player asks the settings for itself.
	const known = deps.storedAudio(pick.id) ?? deps.knownAudio();
	const mode = known ?? 'sub';
	if (known) deps.carryAudio(pick.id, known);
	const { version, caption } = deps.choices(pick.id, mode);
	deps.setBusy(true);
	const here = deps.claim();
	let outcome: SwitchOutcome;
	try {
		outcome = await deps.run(
			{
				to: pick.show,
				episode: deps.episode(),
				at: playback.at,
				row: deps.row(),
				mode,
				version,
				caption,
				rate: playback.rate
			},
			here
		);
	} catch {
		// A switch whose own effects threw switched to nothing, and is the
		// player's to say only while the viewer is still on it.
		outcome = here() ? 'failed' : 'abandoned';
	} finally {
		deps.takeAudio(pick.id);
		deps.setBusy(false);
	}
	if (outcome === 'failed') {
		deps.failed(pick);
		if (playback.playing) deps.resume();
	}
	return outcome;
}
