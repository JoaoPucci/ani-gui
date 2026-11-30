/**
 * The Debug page's flag overrides panel ($lib/diagnostics/flag-overrides
 * reads and names the rows): one change at a time, every choice held
 * while it is out; the view the backend answers a save with replaces
 * the one on show; a save the backend refuses leaves the view as it
 * was and says so. Every attempt that ends bumps `version`, which the
 * page keys the choices on, so a refused choice is drawn back to the
 * saved one. Rendering glue: the panel on screen.
 */
import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import {
	choiceOf,
	readFlagOverrides,
	valueOf,
	type FlagChoice,
	type FlagOverridesState
} from './flag-overrides';

export interface PanelDeps {
	/** Read the view. */
	read: () => Promise<FlagOverridesView>;
	/** Save a flag's override, and answer with the view. */
	send: (name: string, value: boolean | null) => Promise<FlagOverridesView>;
}

export class FlagOverridePanel {
	/** The view as last read. */
	state = $state<FlagOverridesState>({ kind: 'loading' });
	/** A save is out: every choice waits. */
	busy = $state(false);
	/** The last save failed. */
	failed = $state(false);
	/** Bumped when a save ends, kept or refused. */
	version = $state(0);
	/** The choice each flag's radios show, by name. */
	choices = $state<Record<string, FlagChoice>>({});
	readonly #deps: PanelDeps;

	constructor(deps: PanelDeps) {
		this.#deps = deps;
	}

	/** Read the view. */
	async load(): Promise<void> {
		this.state = await readFlagOverrides(this.#deps.read);
	}

	/** `row`'s choice was set to `choice`. */
	async choose(row: FlagOverrideRow, choice: FlagChoice): Promise<void> {
		if (this.busy || choice === choiceOf(row)) return;
		this.busy = true;
		this.failed = false;
		try {
			const view = await this.#deps.send(row.name, valueOf(choice));
			this.state = { kind: 'read', view };
		} catch {
			this.failed = true;
		}
		this.version += 1;
		this.busy = false;
	}
}
