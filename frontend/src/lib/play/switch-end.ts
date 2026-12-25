/**
 * How an episode switch ended, for its caller: the player's own steps,
 * auto-play's subtitle fallback ($lib/play/no-dub) and "Look for the
 * dub" ($lib/play/dub-caught) read it.
 *
 * `runEpisodeSwitch` settles the switch: the lock, the stream's error,
 * the failure shown, a throw logged once. This answers what its body
 * answered or, for one that threw, played when its player had already
 * opened and else failed with the throw. A switch asked quietly shows no
 * failure for a throw either: its caller reads the end and says so.
 */

import { runEpisodeSwitch, type EpisodeSwitch, type EpisodeSwitchPage } from './episode-switch';
import { PLAYED, SKIPPED, type SwitchAsked, type SwitchEnd } from './no-dub';

/** Run the switch to `episode`, asked as `asked`, and answer how it
 *  ended. Never rejects. */
export async function endOfSwitch(
	episode: number,
	asked: SwitchAsked,
	body: (sw: EpisodeSwitch) => Promise<SwitchEnd>,
	page: EpisodeSwitchPage
): Promise<SwitchEnd> {
	let end: SwitchEnd = SKIPPED;
	let opened = false;
	await runEpisodeSwitch(
		episode,
		async (sw) => {
			try {
				end = await body({ ...sw, landed: (o) => (opened = sw.landed(o)) });
			} catch (thrown) {
				end = opened ? PLAYED : { kind: 'failed', error: thrown, asked };
				throw thrown;
			}
		},
		asked.quiet ? { ...page, showFailure: () => {} } : page
	);
	return end;
}
