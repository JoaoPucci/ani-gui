/**
 * The Settings page's saves, out of the page: the page holds the
 * settings and their error block, and this does the rest.
 *
 * Every write goes through the run's write chain, built at its turn:
 * the settings as the backend then holds them, with the page's changes
 * not yet seen saved on top ($lib/settings/page-changes). A typed
 * value's write waits for the typing to stop ($lib/settings/typed-write);
 * a switch saves its switched-off list ($lib/settings/sources-off-save);
 * a language pick saves and then reloads ($lib/settings/locale-picks,
 * $lib/settings/apply-locale); a player type change asks the backend
 * first ($lib/settings/kind-change). A close of the window waits for
 * what is held back ($lib/settings/pending-writes).
 */

import type { Config, ExternalPlayerKind } from '$lib/api';
import { applyLocale } from './apply-locale';
import type { ErrorAction } from './error-block';
import { createKindChange, type AskCommand } from './kind-change';
import { createLocalePicks } from './locale-picks';
import { createPageChanges } from './page-changes';
import type { HeldWrites } from './pending-writes';
import { saveSourcesOff } from './sources-off-save';
import { createTypedWrite } from './typed-write';
import { READ_WAIT_MS, within, type WriteChain, type WriteHooks } from './write-chain';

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
	const changes = createPageChanges();
	// The language the last save this page saw land left stored.
	let storedLocale: string | undefined;
	// The page has been left: a language pick settling later reloads
	// nothing ($lib/settings/locale-picks).
	let left = false;

	function done(sent: Config, actions?: ErrorAction[]): void {
		storedLocale = sent.locale;
		deps.landed(sent, actions);
	}

	// Send the page's changes, as the page holds them at the write's
	// turn, over the settings as the backend then holds them. Answers
	// whether it landed.
	async function send(actions?: ErrorAction[]): Promise<boolean> {
		// The changes the write carries: those made before it is built.
		let at = changes.stamp();
		try {
			const sent = await deps.save(
				(stored) => {
					const cfg = deps.read();
					if (!cfg) throw new Error('the settings were not read');
					at = changes.stamp();
					return changes.onto(stored, cfg);
				},
				{
					failed: () => changes.failed(at),
					landed: (sent) => changes.landed(sent, deps.read() ?? sent)
				}
			);
			done(sent, actions);
			return true;
		} catch (e) {
			deps.failed('save', e);
			return false;
		}
	}

	// The page holds `next`, and what differs from what it held is its
	// change.
	function change(next: Config): void {
		const cfg = deps.read();
		if (cfg) changes.mark(cfg, next);
		deps.write(next);
	}

	function persist(next: Config, actions?: ErrorAction[]): Promise<boolean> {
		// A typed value's write still waiting is left to go: it sends
		// the page's changes as they stand when it fires, after this
		// one, so it saves the typed value even if this write fails,
		// along with the value this failed write left on the page.
		change(next);
		return send(actions);
	}

	// A typed value's write, after the typing stops, or as the page
	// closes. Either way it reads the page at its turn. Sent as the page
	// closes, a failure has no page left to be told on.
	const typedWrite = createTypedWrite(
		() => void send(),
		deps.typedMs ?? 300,
		() => deps.pending.report()
	);
	// While the page is open, a close of the window sends it first.
	const releaseTyped = deps.pending.hold(typedWrite);

	const picks = createLocalePicks({
		changes,
		inUse: deps.locale.inUse,
		stored: () => storedLocale,
		known: deps.locale.known,
		left: () => left,
		// The language in use is the page's again: the select shows it,
		// and no later save carries a pick not saved.
		putBack: (locale) => {
			const cfg = deps.read();
			if (cfg) deps.write({ ...cfg, locale });
			changes.drop('locale');
		}
	});

	// What the command becomes is the backend's to say.
	const changeKind = createKindChange(
		deps.askKind,
		deps.read,
		(next) => persist(next, ['save', 'save_kind']).then(() => {}),
		(e) => deps.failed('save_kind', e),
		() => deps.pending.report()
	);
	// A close waits for a change still asked about or saving. Leaving
	// the page does not stop it, so it stays held until done.
	const releaseKind = deps.pending.hold({
		waiting: changeKind.pending,
		close: changeKind.drained
	});

	return {
		/** The page holds `next`; its changes are saved at once. */
		persist,
		/** The page holds `next`, typed: saved after the typing stops. */
		typed(next: Config): void {
			change(next); // optimistic
			typedWrite.typed();
		},
		/** A switch's save of the switched-off list. Carrying the page's
		 *  settings, it stands for any save, and for a failed save of the
		 *  list only when pressed after it was told ($lib/sources/switches). */
		saveOff(off: string[], told: boolean): Promise<void> {
			return saveSourcesOff(
				{
					read: deps.read,
					write: deps.write,
					changes,
					save: deps.save,
					landed: (sent) => done(sent, told ? ['save', 'save_sources'] : ['save'])
				},
				off
			);
		},
		/** The language picked: saved, then the app reloads into it, once
		 *  every write held back or still out has landed, within the same
		 *  bound as a close's. Only the latest pick, once saved, reloads;
		 *  one not saved is put back, and the error block says why. Order
		 *  (save, then reload) is load-bearing ($lib/settings/apply-locale). */
		setLocale(locale: string): void {
			const cfg = deps.read();
			if (!cfg) return;
			const pick = picks.begin();
			void applyLocale(locale, cfg, {
				persist: (next) => pick.settle(persist(next)),
				current: pick.current,
				drain: () => within(deps.pending.flush(), READ_WAIT_MS),
				setRuntimeLocale: deps.locale.reload
			}).catch(() => {
				/* not saved: the error block already says so */
			});
		},
		/** The player type picked. */
		setKind(kind: ExternalPlayerKind): void {
			void changeKind(kind);
		},
		/** The page closes. */
		close(): void {
			left = true;
			typedWrite.close();
			releaseTyped();
			// A change whose save failed goes with the page, once the writes
			// already out have run (the typed value just sent among them,
			// which carries it, being built before any other page's next
			// write). A write the page leaves behind, a switch press or a
			// type change still held, then carries only what is still to be
			// saved.
			void deps.chain()(async () => changes.close());
			void changeKind.drained().then(releaseKind);
		}
	};
}
