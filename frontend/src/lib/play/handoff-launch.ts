/**
 * A launch of the episode on screen in another player: "Open in …"
 * (the external player) and Syncplay. Red stub: the launch as the
 * player page ran it, a throw passed on.
 */

import { runOwnedPlay, type PlayOwner } from './owned-play';

/** What the page owns for a launch. */
export interface HandoffLaunch {
	/** The visit the launch is for, claimed at the click. */
	owner: PlayOwner;
	/** Stop the embedded video, and whatever would start it again. */
	stop(): void;
	/** Raise or drop the launch's busy look. */
	setBusy(busy: boolean): void;
	/** Ask the backend to launch the episode. */
	launch(): Promise<unknown>;
	/** A failure's copy with the other audio's answer, which may wait on
	 *  a cache lookup. */
	word(e: unknown): Promise<string>;
	/** A failure's copy without that answer. */
	plain(e: unknown): string;
	/** The launch started: say so. */
	played(): void;
	/** The launch failed: show `message`, about `error`. */
	failed(message: string, error: unknown): void;
}

/** Launch through `l`. */
export async function launchHandoff(what: string, l: HandoffLaunch): Promise<void> {
	void what;
	l.stop();
	l.setBusy(true);
	try {
		const outcome = await runOwnedPlay(l.owner, l.launch, l.word);
		if (outcome.kind === 'played') l.played();
		else if (outcome.kind === 'failed') l.failed(outcome.message, outcome.error);
	} finally {
		l.setBusy(false);
	}
}
