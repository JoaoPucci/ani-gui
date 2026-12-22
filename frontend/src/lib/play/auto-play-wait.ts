/**
 * The player's Auto-play switch and an episode's end, before the
 * settings are in. Whether auto-play steps is itself a setting, so both
 * wait for the settings ($lib/play/settings-press `wait`), each for at
 * most its bound from its own start. An end that waits for a press made
 * meanwhile can so wait past its own bound, by as much as that press's
 * wait outlasts it.
 *
 * The switch waits with a busy look of its own and holds nothing else of
 * the page: a second press meanwhile is refused, and past the wait it
 * turns nothing and says so. An episode's end is no press of the
 * viewer's: it says nothing and shows nothing busy. It takes every press
 * of the switch made before it decides, one made before the end and one
 * made while the end waits alike: it waits for that press in turn, so
 * turning auto-play off during the wait means the end does not step.
 * Past the wait, or once the settings have settled, it decides by the
 * value as it then stands. A viewer who left gets nothing from either.
 */

import { settleOnThrow } from '$lib/settle-on-throw';
import type { SettingsWait } from './settings-press';

export interface AutoPlayWaitDeps {
	/** The settings press's plain wait: none once the settings have
	 *  settled, either way. */
	wait(): Promise<SettingsWait> | null;
	/** The switch looks busy, or no longer. */
	busy(waiting: boolean): void;
}

export interface AutoPlayWait {
	/** The switch pressed: `turn` once the settings are in, at once when
	 *  they have settled; `gaveUp` when they did not come in time. */
	press(turn: () => unknown, gaveUp: () => void): void;
	/** An episode ended: `decide` once the settings have settled or their
	 *  wait ran out, after the switch's press waiting by then has gone
	 *  its way. */
	end(decide: () => unknown): void;
}

export function createAutoPlayWait(deps: AutoPlayWaitDeps): AutoPlayWait {
	// The switch's press waiting for the settings, settled with what
	// came of its wait once it has turned, given up, or found the viewer
	// gone. Never rejects.
	let pressing: Promise<SettingsWait> | null = null;

	const run = (what: string, act: () => unknown) => settleOnThrow(`auto-play: ${what}`, act);

	return {
		press(turn, gaveUp) {
			if (pressing) return;
			const wait = deps.wait();
			if (!wait) return void run('the switch could not turn', turn);
			deps.busy(true);
			pressing = wait.then(async (came) => {
				pressing = null;
				// Not awaited: each runs at once, so `turn` has turned by
				// the time an end that waited on the same read reads it.
				void run('the switch could not let go of its busy look', () => deps.busy(false));
				if (came === 'in') await run('the switch could not turn', turn);
				else if (came === 'late') await run('the switch could not say it gave up', gaveUp);
				return came;
			});
		},
		end(decide) {
			const decided = () => run('the end could not decide', decide);
			// After the press waiting by then, unless it found the viewer gone.
			const afterPress = async () => {
				if (pressing && (await pressing) === 'left') return;
				await decided();
			};
			const wait = deps.wait();
			// Settled while a press still finishes its own wait.
			if (!wait) return void afterPress();
			void wait.then((came) => (came === 'left' ? undefined : afterPress()));
		}
	};
}
