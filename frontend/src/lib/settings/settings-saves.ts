/**
 * The Settings page's saves, out of the page: it holds the settings
 * and their error block, and this does the rest ($lib/settings/*).
 * Stub.
 */

import type { Config, ExternalPlayerKind } from '$lib/api';
import type { ErrorAction } from './error-block';
import type { AskCommand } from './kind-change';
import type { HeldWrites } from './pending-writes';
import type { WriteChain, WriteHooks } from './write-chain';

/** What the saves are run with. */
export interface SettingsSavesDeps {
	/** The settings as the page holds them; `null` before they are read. */
	read(): Config | null;
	/** Hold `cfg` as the page's settings. */
	write(cfg: Config): void;
	/** A save landed, carrying `sent`, standing for `actions`. */
	landed(sent: Config, actions?: ErrorAction[]): void;
	/** A save made by `action` failed. */
	failed(action: ErrorAction, error: unknown): void;
	/** Write a change at its turn ($lib/settings/write-chain). */
	save(change: (stored: Config) => Config, hooks?: WriteHooks): Promise<Config>;
	/** The run's write chain. */
	chain(): WriteChain;
	/** The run's pending writes ($lib/settings/pending-writes). */
	pending: {
		hold(writes: HeldWrites): () => void;
		report(): void;
		flush(): Promise<void>;
	};
	/** What a player type change makes of the command (the backend). */
	askKind: AskCommand;
	/** The app's language. */
	locale: {
		inUse(): string;
		known(locale: string): boolean;
		/** Reload the app into `locale`. */
		reload(locale: string): void;
	};
	/** A typed value's wait after its last keystroke. */
	typedMs?: number;
}

export function createSettingsSaves(deps: SettingsSavesDeps) {
	void deps;
	return {
		/** The page holds `next`; its changes are saved at once. */
		persist: async (next: Config, actions?: ErrorAction[]): Promise<boolean> => {
			void next;
			void actions;
			return false;
		},
		/** The page holds `next`, typed: saved after the typing stops. */
		typed: (next: Config): void => void next,
		/** A switch's save of the switched-off list. */
		saveOff: async (off: string[], told: boolean): Promise<void> => {
			void off;
			void told;
		},
		/** The language picked. */
		setLocale: (locale: string): void => void locale,
		/** The player type picked. */
		setKind: (kind: ExternalPlayerKind): void => void kind,
		/** The page closes. */
		close: (): void => {}
	};
}
