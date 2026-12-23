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
 * none stored ($lib/history/carry-audio.ts), and that audio, when it is
 * known, is handed to the next player of the pick
 * ($lib/play/switch-audio.ts) before the switch runs; whatever the
 * switch did, nothing is left carried once it is over: the pick's player
 * takes it as it mounts, and the switch takes back whatever is left. A switch that failed — one whose own
 * effects threw among them — says so, and the episode on screen goes on
 * as it was: playing again if it was playing, or something started it
 * meanwhile. One abandoned — the viewer left — does neither, and so
 * does one that threw once the viewer had left, or when whether they had
 * left could not be told: the player is claimed as the switch runs, and
 * the switch gets that claim. A step around the switch that throws
 * settles it the same way, logged once: the page holds no promise of
 * it, so nothing is left to reject.
 *
 * The page is an adapter: it hands in the video, the lock, the audio
 * stores and the switch with its own effects.
 */

import type { KitsuAnimeRef, VersionKind } from '$lib/api';
import type { AudioMode } from './audio-choice';
import type { SwitchOutcome, SwitchRequest } from './switch-show';
import { holdsOf, placeAt, type Place, type ServedFile } from './file-place';
import { settleOnThrow } from '$lib/settle-on-throw';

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
	/** The Sub or Dub the session plays in, when it is known: the show's
	 *  own, the one it was switched in, the one it was started in, or the
	 *  Settings value. Null when none of these is known. */
	knownAudio: () => AudioMode | null;
	carryAudio: (showId: string, audio: AudioMode) => void;
	takeAudio: (showId: string) => void;
	/** The version remembered for the pick, and the captions for a play
	 *  of it in `mode`. */
	choices: (showId: string, mode: AudioMode) => { version?: VersionKind; caption?: string };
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

/** What a switch had done, for settling one that threw. */
interface SwitchRun {
	/** What the switch itself came to, once it did. */
	outcome?: SwitchOutcome;
	/** The switch's claim on the player, once taken. */
	here?: () => boolean;
	/** Lets go of the episode on screen, once it is held. */
	release?: (play: boolean) => void;
	/** The failure was said, or saying it was tried. */
	told?: boolean;
	/** The episode on screen was let go of, or letting go was tried. */
	released?: boolean;
}

/** Switch to `pick`, from the place `at` when given — the one the
 *  picker opened at — else from where playback stands; what came of
 *  it, or `skipped` when there was no pick or the lock was held.
 *
 *  The player holds no promise of the switch: it never rejects. A step
 *  that throws is logged once, with whatever settling it throws on the
 *  same line. A switch that came to an outcome keeps it; one that threw
 *  before it came to anything failed while the viewer is still on the
 *  player, and was left otherwise. A failure is said once, and the
 *  episode on screen goes on as it was; any other lets go of it playing
 *  nothing. */
export async function switchToPick(
	pick: Pick | null,
	deps: PickSwitchDeps,
	at?: Place
): Promise<SwitchOutcome | 'skipped'> {
	if (!pick) return 'skipped';
	const ran: SwitchRun = {};
	let result: SwitchOutcome | 'skipped' = 'failed';
	await settleOnThrow(
		'pick switch: the switch could not be settled',
		async () => {
			result = await switched(pick, deps, ran, at);
		},
		() => {
			result = ran.outcome ?? (stillHere(ran.here) ? 'failed' : 'abandoned');
		},
		() => {
			if (result === 'failed' && !ran.told) tell(pick, deps, ran);
		},
		() => {
			if (ran.release && !ran.released) letGo(ran, result === 'failed');
		}
	);
	return result;
}

async function switched(
	pick: Pick,
	deps: PickSwitchDeps,
	ran: SwitchRun,
	at?: Place
): Promise<SwitchOutcome | 'skipped'> {
	if (deps.busy()) return 'skipped';
	const playback = deps.playback();
	const playing = deps.episode();
	const served = deps.served?.();
	// The place handed in, the picker's, else where playback stands.
	const from = at ?? placeAt(playing, playback.at, served ? holdsOf(playing, served) : undefined);
	ran.release = deps.hold();
	const outcome = await runHeld(pick, deps, from, playback, ran);
	// Say a failed switch failed, and let go of the episode on screen
	// whatever saying it does: a failed switch leaves it going on as it
	// was; any other lets go of it playing nothing, as the pick's player
	// has the screen, or the viewer left, or whether they had could not
	// be told.
	try {
		if (outcome === 'failed') tell(pick, deps, ran);
	} finally {
		letGo(ran, outcome === 'failed');
	}
	return outcome;
}

/** Say the switch to `pick` failed, noted as tried. */
function tell(pick: Pick, deps: PickSwitchDeps, ran: SwitchRun): void {
	ran.told = true;
	deps.failed(pick);
}

/** Let go of the episode on screen, playing it on when `play` says so,
 *  noted as tried. */
function letGo(ran: SwitchRun, play: boolean): void {
	ran.released = true;
	ran.release?.(play);
}

/** Whether the viewer is still on the player: unknown, and so taken
 *  as gone, when asking throws; still there before the player is
 *  claimed, the click having just been made. */
function stillHere(here: (() => boolean) | undefined): boolean {
	try {
		return here?.() ?? true;
	} catch {
		return false;
	}
}

/** The switch, with the episode on screen held: what came of it, also
 *  put in `ran` as soon as it settles, as is the claim once taken. Whatever throws before the
 *  audio is taken back, the audio is not left carried; whatever
 *  throws before the lock is freed, the lock, once taken, is freed. */
async function runHeld(
	pick: Pick,
	deps: PickSwitchDeps,
	from: Place,
	playback: Playback,
	ran: SwitchRun
): Promise<SwitchOutcome> {
	let locked = false;
	let outcome: SwitchOutcome;
	try {
		// With none known it plays in Sub, which is no one's choice: the
		// pick's player asks the settings for itself.
		const known = deps.storedAudio(pick.id) ?? deps.knownAudio();
		const mode = known ?? 'sub';
		if (known) deps.carryAudio(pick.id, known);
		const { version, caption } = deps.choices(pick.id, mode);
		const row = deps.row();
		locked = true;
		deps.setBusy(true);
		const here = deps.claim();
		ran.here = here;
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
