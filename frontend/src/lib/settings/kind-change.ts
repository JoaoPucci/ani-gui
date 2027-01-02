/**
 * Changing the external player's type in Settings (mpv, VLC, IINA,
 * Custom). What the command becomes is the backend's rule
 * (`backend/src/commands/external_player_kind_change.rs`): the page
 * asks it, then saves the new type and that command together.
 *
 * Changes are taken one at a time, in the order they were made, so a
 * quick second change is asked about from where the first one left the
 * command. A question that fails changes nothing, and `onFail` hears of
 * it: the new type saved with the old command is the state the rule
 * exists to prevent. An answer that is not a command is a failed
 * question too. A command the user edits while the answer is on
 * its way is theirs, and the answer does not replace it. `wrote` hears
 * when the page holds a command the answer changed, so the page can
 * hand the field it lands in to the viewer ($lib/written-field).
 */

import type { Config, ExternalPlayerKind } from '$lib/api';
import { createHeldQueue } from './held-queue';

/** Asks the backend what `command` becomes going from `from` to `to`. */
export type AskCommand = (
	command: string,
	from: ExternalPlayerKind,
	to: ExternalPlayerKind
) => Promise<string>;

/**
 * A change of type for the config `current` returns, saved through
 * `save`, which puts the change on the page before it returns its
 * promise; `onFail` hears of a question that failed, and `wrote` of a
 * command the answer changed, once the page holds it. Each call's
 * promise settles once its change is saved, or given up.
 */
export function createKindChange(
	ask: AskCommand,
	current: () => Config | null,
	save: (next: Config) => Promise<void>,
	onFail: (error: unknown) => void = () => {},
	changed: () => void = () => {},
	wrote: () => void = () => {}
) {
	// Held back before the settings chain until asked about: a close
	// waits for every change made ($lib/settings/pending-writes).
	const queue = createHeldQueue(changed);
	const run = (to: ExternalPlayerKind): Promise<void> => queue.enqueue(() => change(to));
	return Object.assign(run, {
		/** Whether a change has not finished: asked about and saved. */
		pending: () => queue.waiting() > 0,
		/** Settles once every change made so far has finished. */
		drained: queue.drained
	});

	async function change(to: ExternalPlayerKind): Promise<void> {
		const before = current();
		if (!before) return;
		let command: string;
		try {
			const answer: unknown = await ask(before.external_player, before.external_player_kind, to);
			if (typeof answer !== 'string') throw new Error('an answer that is not a command');
			command = answer;
		} catch (e) {
			// Unanswered: the new type with the old command is what the
			// rule prevents, so nothing changes, and the page says so.
			onFail(e);
			return;
		}
		const now = current() ?? before;
		if (now.external_player !== before.external_player) command = now.external_player;
		// The page holds it once `save` is called.
		const saved = save({ ...now, external_player_kind: to, external_player: command });
		if (command !== now.external_player) wrote();
		await saved;
	}
}
