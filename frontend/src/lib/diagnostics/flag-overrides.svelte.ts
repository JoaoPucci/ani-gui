/**
 * The Debug page's flag overrides panel ($lib/diagnostics/flag-overrides
 * reads and names the rows): one change at a time, every choice held
 * while it is out; the view the backend answers a save with replaces
 * the one on show; a save the backend refuses leaves the view as it
 * was and says so. The radios show `choices`, a choice per flag the
 * panel keeps: the saved one after every read and save, so a refused
 * choice, or one made while another save is out, goes back to it
 * without the radios being drawn again (a keyboard user keeps their
 * place). Rendering glue: the panel on screen.
 */
import type { FlagOverrideRow, FlagOverridesView } from '$lib/api';
import {
	choiceOf,
	isFlagsView,
	readFlagOverrides,
	valueOf,
	type FlagChoice,
	type FlagOverridesState
} from './flag-overrides';
import { settleOnThrow } from '$lib/settle-on-throw';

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
	/** The choice each flag's radios show, by name. */
	choices = $state<Record<string, FlagChoice>>({});
	readonly #deps: PanelDeps;

	constructor(deps: PanelDeps) {
		this.#deps = deps;
	}

	/** Read the view. */
	async load(): Promise<void> {
		this.#show(await readFlagOverrides(this.#deps.read));
	}

	#show(state: FlagOverridesState): void {
		this.state = state;
		this.#reset();
	}

	/** Every flag's radios back to its saved choice. */
	#reset(): void {
		if (this.state.kind !== 'read') return;
		this.choices = Object.fromEntries(this.state.view.flags.map((f) => [f.name, choiceOf(f)]));
	}

	/** `row`'s choice was set to `choice`. */
	async choose(row: FlagOverrideRow, choice: FlagChoice): Promise<void> {
		if (this.busy) {
			this.choices[row.name] = choiceOf(row);
			return;
		}
		if (choice === choiceOf(row)) return;
		this.busy = true;
		this.failed = false;
		// The page holds no promise of the choice: a throw putting the
		// radios back is logged, the save is said to have failed, and the
		// choices are let go all the same.
		await settleOnThrow(
			'flag overrides: a choice could not be settled',
			() => this.#save(row, choice),
			() => (this.failed = true)
		);
		this.busy = false;
	}

	/** Save `choice` for `row` and show what the backend answers. */
	async #save(row: FlagOverrideRow, choice: FlagChoice): Promise<void> {
		try {
			const view: unknown = await this.#deps.send(row.name, valueOf(choice));
			// An answer with no list of flags is no answer the backend
			// gives: the save is taken as refused.
			if (!isFlagsView(view)) throw new Error('no list of flags');
			this.#show({ kind: 'read', view });
		} catch {
			this.failed = true;
			this.#reset();
		}
	}
}
