/**
 * The Settings page's player type changes, out of its saves
 * ($lib/settings/settings-saves): what the command becomes is asked of
 * the backend first ($lib/settings/kind-change), then the type and
 * that command are saved with the page's other changes. A question
 * that fails is told to the page as a failed save of the type. Once
 * the page holds a command the answer changed, it is told so; a
 * telling that throws is logged, and the change still saves
 * ($lib/settings/save-telling). A close of the window waits for a
 * change still asked about or saving ($lib/settings/pending-writes).
 * Split from settings-saves.ts for the per-file complexity bar.
 */

import type { Config, ExternalPlayerKind } from '$lib/api';
import type { ErrorAction } from './error-block';
import { createKindChange, type AskCommand } from './kind-change';
import type { HeldWrites } from './pending-writes';
import { loggedAs, tellWritten } from './save-telling';

/** What the type changes are run with. */
export interface KindSavesDeps {
	/** What a player type change makes of the command (the backend). */
	ask: AskCommand;
	/** The settings as the page holds them; `null` before they are read. */
	read(): Config | null;
	/** The page holds `next`, saved at once, standing for `actions`;
	 *  answers whether it landed. */
	persist(next: Config, actions: ErrorAction[]): Promise<boolean>;
	/** A failure told to a page that may be gone. */
	tell(action: ErrorAction, error: unknown): void;
	/** The run's pending writes ($lib/settings/pending-writes). */
	pending: {
		hold(writes: HeldWrites): () => void;
		report(): void;
	};
	/** The page holds a command a type change's answer changed. */
	written: () => void;
}

export function createKindSaves(deps: KindSavesDeps) {
	const changeKind = createKindChange(
		deps.ask,
		deps.read,
		(next) => deps.persist(next, ['save', 'save_kind']).then(() => {}),
		(e) => deps.tell('save_kind', e),
		() => deps.pending.report(),
		() => tellWritten(deps.written)
	);
	// A close waits for a change still asked about or saving. Leaving
	// the page does not stop it, so it stays held until done.
	const release = deps.pending.hold({
		waiting: changeKind.pending,
		close: changeKind.drained
	});

	return {
		/** The player type picked. */
		setKind(kind: ExternalPlayerKind): void {
			void changeKind(kind).catch(loggedAs('settings: the player type could not be changed'));
		},
		/** The page closes: a change still out stays held until done. */
		close(): void {
			void changeKind.drained().then(release);
		}
	};
}
