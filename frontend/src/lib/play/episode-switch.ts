/**
 * Settling an episode switch on the player: a tile, Previous or Next,
 * auto-play, a recheck that cleared, a Reload's fresh resolve. The
 * page starts it with `void` and holds no promise of it, so a step
 * that throws — building the request, marking the episode started,
 * wording a failure, following the episode the session played, the
 * record once the player opened — is nobody's to catch there.
 *
 * The page hands the switch's body to `runEpisodeSwitch`, and the body
 * reports what it holds and how far it came through the
 * `EpisodeSwitch` it is given. The lock is let go however the body
 * ends. A throw is logged once and never passed on. Unless the player
 * already opened on the switch's session, or the viewer left the
 * visit, it shows the failure a failed play shows, once, and the
 * stream still on screen gets its error back.
 *
 * The page is an adapter: it hands in its lock, its error, its
 * failure overlay and the switch itself.
 */

import { settleOnThrow } from '$lib/settle-on-throw';

/** What the page owns for a switch. */
export interface EpisodeSwitchPage {
	/** Hold the switch lock for `episode`: the busy look, the veil. */
	hold(episode: number): void;
	/** Let the lock go. */
	letGo(): void;
	/** Take the error of the stream on screen off it, for the stream
	 *  the switch brings; the error taken, if any. */
	takeError(): string | null;
	/** Put `error` back on the stream still on screen, unless another
	 *  error stands there now. */
	putBackError(error: string | null): void;
	/** Show the play failure for `episode`. */
	showFailure(episode: number, message: string): void;
	/** The failure copy for a throw, worded without a lookup. */
	word(thrown: unknown): string;
}

/** What the switch's body reports as it goes. */
export interface EpisodeSwitch {
	/** Take the lock. `here` is the switch's claim: whether the viewer
	 *  is still on the visit it was started for. */
	hold(here: () => boolean): void;
	/** The play failed, worded `message`: say so. With `null` the page
	 *  says it its own way, or its caller does ($lib/play/no-dub).
	 *  Nothing replaced the stream on screen, so its error stands. */
	failed(message: string | null): void;
	/** Whether the player opened on the switch's session, noted. */
	landed(opened: boolean): boolean;
	/** The switch replaced nothing on screen: the stream's error stands,
	 *  while the viewer is still on the visit. */
	unreplaced(): void;
}

/** Run the switch to `episode` (see the module notes). Never rejects. */
export function runEpisodeSwitch(
	episode: number,
	body: (sw: EpisodeSwitch) => Promise<void>,
	page: EpisodeSwitchPage
): Promise<void> {
	let held = false;
	let opened = false;
	let told = false;
	let restored = false;
	let errorBefore: string | null = null;
	// Until the switch claims the visit, nothing has been awaited: the
	// viewer who started it is still there.
	let here = () => true;
	const tell = (message: string) => {
		told = true;
		page.showFailure(episode, message);
	};
	const putBack = () => {
		if (restored) return;
		restored = true;
		page.putBackError(errorBefore);
	};
	const sw: EpisodeSwitch = {
		hold: (claim) => {
			here = claim;
			held = true;
			page.hold(episode);
			errorBefore = page.takeError();
		},
		failed: (message) => {
			told = true;
			if (message !== null) tell(message);
			putBack();
		},
		landed: (o) => (opened = o),
		unreplaced: () => {
			if (here()) putBack();
		}
	};
	// The switch is the viewer's to hear about until its player opened,
	// or they left.
	const theirs = () => !opened && here();
	return settleOnThrow(
		'player: the episode switch could not be settled',
		async () => {
			try {
				await body(sw);
			} finally {
				if (held) page.letGo();
			}
		},
		(thrown) => {
			if (!told && theirs()) tell(page.word(thrown));
		},
		() => {
			if (held && theirs()) putBack();
		}
	);
}
