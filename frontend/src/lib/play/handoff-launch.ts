/**
 * A launch of the episode on screen in another player: "Open in …"
 * (the external player) and Syncplay. The player page starts it from a
 * menu item and holds no promise of it.
 *
 * The launch stops the embedded video, so two players do not stack
 * their audio, holds its busy look while the backend resolves and
 * spawns, and says it started or shows why it failed — worded with the
 * other audio's answer, which may wait on a cache lookup. A failure is
 * for the visit the launch was claimed on: one that lands after the
 * viewer moved on shows nothing ($lib/play/owned-play).
 *
 * A step that throws is settled here: the busy look never stays up, a
 * failure whose wording throws is shown plainly (wordedOrPlain), and a
 * throw before the launch came to anything shows the launch's failure
 * while the viewer is still there. One that started, or was already
 * said to fail, says nothing more. Logged once; never rejects.
 *
 * The page is an adapter: it hands in the claim, the video, its busy
 * flag, the backend call, the copy and its surfaces.
 */

import { runOwnedPlay, type PlayOwner } from './owned-play';
import { wordedOrPlain } from './play-settle';
import { settleOnThrow } from '$lib/settle-on-throw';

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

/** Launch through `l` (see the module notes); `what` names the launch
 *  in the log. */
export function launchHandoff(what: string, l: HandoffLaunch): Promise<void> {
	// Settled once the launch started or its failure was shown (or
	// tried): a throw after that says nothing more.
	let settled = false;
	return settleOnThrow(
		`${what}: the launch could not be settled`,
		async () => {
			l.stop();
			l.setBusy(true);
			try {
				const outcome = await runOwnedPlay(l.owner, l.launch, (e) =>
					wordedOrPlain(
						() => l.word(e),
						() => l.plain(e)
					)
				);
				if (outcome.kind === 'abandoned') return;
				settled = true;
				if (outcome.kind === 'played') l.played();
				else l.failed(outcome.message, outcome.error);
			} finally {
				l.setBusy(false);
			}
		},
		(thrown) => {
			if (settled || !l.owner.isCurrent()) return;
			l.failed(l.plain(thrown), thrown);
		}
	);
}
