/**
 * Settling an episode switch on the player: a tile, Previous or Next,
 * auto-play, a recheck that cleared, a Reload's fresh resolve. The
 * page starts it with `void` and holds no promise of it.
 *
 * Red stub: the body runs as the page ran it, the lock let go however
 * it ends, and a throw passed on.
 */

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
	/** The play failed, worded `message`: say so. Nothing replaced the
	 *  stream on screen, so its error stands. */
	failed(message: string): void;
	/** Whether the player opened on the switch's session, noted. */
	landed(opened: boolean): boolean;
	/** The switch replaced nothing on screen: the stream's error stands,
	 *  while the viewer is still on the visit. */
	unreplaced(): void;
}

/** Run the switch to `episode`. */
export async function runEpisodeSwitch(
	episode: number,
	body: (sw: EpisodeSwitch) => Promise<void>,
	page: EpisodeSwitchPage
): Promise<void> {
	let held = false;
	let errorBefore: string | null = null;
	let here = () => true;
	const sw: EpisodeSwitch = {
		hold: (claim) => {
			here = claim;
			held = true;
			page.hold(episode);
			errorBefore = page.takeError();
		},
		failed: (message) => {
			page.showFailure(episode, message);
			page.putBackError(errorBefore);
		},
		landed: (opened) => opened,
		unreplaced: () => {
			if (here()) page.putBackError(errorBefore);
		}
	};
	try {
		await body(sw);
	} finally {
		if (held) page.letGo();
	}
}
