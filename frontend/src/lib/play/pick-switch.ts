/**
 * The lifecycle of "Switch to it now" on the player: what happens
 * around the switch itself ($lib/play/switch-show.ts).
 *
 * One switch at a time, and none while another play of the page holds
 * the switch lock. Where it picks up is the place handed in — the one
 * the picker opened at — or else where playback stands as it begins;
 * the speed is read then too, and the video is held paused through the
 * between-episodes band, whatever starts it meanwhile. In a file that
 * holds a later episode too, the place is in the episode the moment is
 * in. The pick plays in its own Sub or Dub, or the session's when it has
 * none stored ($lib/history/carry-audio.ts), and that audio is handed to
 * the next player of the pick ($lib/play/switch-audio.ts) before the
 * switch runs; whatever the switch did, nothing is left carried once it
 * is over: the pick's player takes it as it mounts, and the switch takes
 * back whatever is left. A switch that
 * failed — one whose own effects threw among them — says so, and the
 * episode on screen goes on as it was: playing again if it was playing,
 * or something started it meanwhile. One abandoned — the viewer left —
 * does neither, and so does one that threw once the viewer had left, or
 * when whether they had left could not be told: the player is claimed
 * as the switch runs, and the switch gets that claim.
 *
 * The page is an adapter: it hands in the video, the lock, the audio
 * stores and the switch with its own effects.
 */

import type { KitsuAnimeRef, VersionKind } from '$lib/api';
import type { AudioMode } from './audio-choice';
import type { SwitchOutcome, SwitchRequest } from './switch-show';
import { holdsOf, placeAt, type Place, type ServedFile } from './file-place';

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
	rate: number;
}

export interface PickSwitchDeps {
	/** Whether a switch, or another play of the page, holds the lock. */
	busy: () => boolean;
	setBusy: (busy: boolean) => void;
	playback: () => Playback;
	/** Hold the episode on screen paused through the switch, whatever
	 *  starts it meanwhile ($lib/play/hold-playback): what it returns
	 *  lets go of it, playing it again when `play` says so and it was
	 *  playing or something started it meanwhile. */
	hold: () => (play: boolean) => void;
	/** The pick's own stored Sub or Dub, if any. */
	storedAudio: (showId: string) => AudioMode | undefined;
	/** The Sub or Dub the session plays in. */
	sessionAudio: () => AudioMode;
	carryAudio: (showId: string, audio: AudioMode) => void;
	takeAudio: (showId: string) => void;
	/** The version and captions remembered for the pick. */
	choices: (showId: string) => { version?: VersionKind; caption?: string };
	/** The episode playing. */
	episode: () => number;
	/** What the file on screen holds, as its play said: in a file that
	 *  holds a later episode too, the switch asks from the episode and
	 *  point the moment is in, as a reload does ($lib/play/file-place). */
	served?: () => ServedFile;
	/** The card row the session is for. */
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

/** Switch to `pick`, from the place `at` when given — the one the
 *  picker opened at — else from where playback stands; what came of
 *  it, or `skipped` when there was no pick or the lock was held. */
export async function switchToPick(
	pick: Pick | null,
	deps: PickSwitchDeps,
	at?: Place
): Promise<SwitchOutcome | 'skipped'> {
	if (!pick || deps.busy()) return 'skipped';
	const playback = deps.playback();
	const playing = deps.episode();
	const served = deps.served?.();
	// The place handed in, the picker's, else where playback stands.
	const from = at ?? placeAt(playing, playback.at, served ? holdsOf(playing, served) : undefined);
	const release = deps.hold();
	const ran: { outcome?: SwitchOutcome } = {};
	let outcome: SwitchOutcome;
	try {
		outcome = await runHeld(pick, deps, from, playback, ran);
	} catch (err) {
		// A step threw: before the switch, nothing switched and the
		// episode on screen goes on as it was; after it, it goes as the
		// switch left it.
		settle(pick, deps, release, ran.outcome);
		throw err;
	}
	settle(pick, deps, release, outcome);
	return outcome;
}

/** Say a failed switch failed, and let go of the episode on screen
 *  whatever saying it does: a failed switch, or none at all, leaves it
 *  going on as it was; any other lets go of it playing nothing, as the
 *  pick's player has the screen, or the viewer left, or whether they
 *  had could not be told. */
function settle(
	pick: Pick,
	deps: PickSwitchDeps,
	release: (play: boolean) => void,
	outcome: SwitchOutcome | undefined
): void {
	try {
		if (outcome === 'failed') deps.failed(pick);
	} finally {
		release(outcome === undefined || outcome === 'failed');
	}
}

/** Whether the viewer is still on the player: unknown, and so taken
 *  as gone, when asking throws. */
function stillHere(here: () => boolean): boolean {
	try {
		return here();
	} catch {
		return false;
	}
}

/** The switch, with the episode on screen held: what came of it, also
 *  put in `ran` as soon as it settles. Whatever throws before the
 *  audio is taken back, the audio is not left carried; whatever
 *  throws before the lock is freed, the lock, once taken, is freed. */
async function runHeld(
	pick: Pick,
	deps: PickSwitchDeps,
	from: Place,
	playback: Playback,
	ran: { outcome?: SwitchOutcome }
): Promise<SwitchOutcome> {
	let locked = false;
	let outcome: SwitchOutcome;
	try {
		const mode = deps.storedAudio(pick.id) ?? deps.sessionAudio();
		deps.carryAudio(pick.id, mode);
		const { version, caption } = deps.choices(pick.id);
		const row = deps.row();
		locked = true;
		deps.setBusy(true);
		const here = deps.claim();
		try {
			outcome = await deps.run(
				{
					to: pick.show,
					episode: from.episode,
					at: from.seconds,
					row,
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
			outcome = stillHere(here) ? 'failed' : 'abandoned';
		}
		ran.outcome = outcome;
	} finally {
		try {
			deps.takeAudio(pick.id);
		} finally {
			if (locked) deps.setBusy(false);
		}
	}
	return outcome;
}
