/**
 * The Diagnostics page's actions on what it loads: Refresh (app info and
 * the history list), Clear history, and Clear metadata cache. The page
 * is a thin adapter: it renders the state this hands it and wires the
 * buttons to the actions.
 *
 * The rules:
 *
 *   - One action at a time. Every action holds `busy` while it is out,
 *     and an action asked for while another is out starts nothing. A
 *     list read before a clear and answered after it would otherwise
 *     bring the rows back.
 *   - A message is about the last action. A refresh takes down every
 *     earlier failure of the history section, the clear's included, and
 *     shows what the load finds. A clear takes down its own earlier
 *     failure as it starts; when it lands the list is known empty, so a
 *     load's earlier failure goes too. A clear that fails leaves an
 *     earlier load's failure in place, beside its own.
 *   - The metadata cache clear keeps its own outcome, taken down when
 *     it starts again.
 *   - An answer the page cannot read is a failed read, as a request
 *     that fails is: app info that is not an object, or whose removed
 *     paths are not a list of text; a history that is not a list of
 *     rows each with its id as text ($lib/diagnostics/answer-shape).
 */

import type { AppInfo, HistoryEntry } from '$lib/api';
import { isListOf, isRecord } from './answer-shape';
import { describedOr } from '$lib/described-or';
import { settleOnThrow } from '$lib/settle-on-throw';

export interface DiagnosticsState {
	info: AppInfo | null;
	infoError: string | null;
	/** Null until a load has read the list. */
	history: HistoryEntry[] | null;
	/** The last load's failure. */
	historyError: string | null;
	/** The last clear's failure. */
	historyClearError: string | null;
	/** Whether the last metadata cache clear landed. */
	cacheCleared: boolean;
	cacheError: string | null;
	/** Whether an action is out. */
	busy: boolean;
}

export interface DiagnosticsDeps {
	appInfo(): Promise<AppInfo>;
	historyList(): Promise<HistoryEntry[]>;
	historyClear(): Promise<void>;
	metaCacheClear(): Promise<void>;
	/** The words a failure is shown with. */
	describe(error: unknown): string;
	/** Hands the page each new state. */
	changed(state: DiagnosticsState): void;
}

export interface DiagnosticsActions {
	readonly state: DiagnosticsState;
	refresh(): Promise<void>;
	clearHistory(): Promise<void>;
	clearCache(): Promise<void>;
}

export const INITIAL_DIAGNOSTICS: DiagnosticsState = {
	info: null,
	infoError: null,
	history: null,
	historyError: null,
	historyClearError: null,
	cacheCleared: false,
	cacheError: null,
	busy: false
};

export function createDiagnosticsActions(deps: DiagnosticsDeps): DiagnosticsActions {
	let state: DiagnosticsState = { ...INITIAL_DIAGNOSTICS };
	const set = (patch: Partial<DiagnosticsState>) => {
		state = { ...state, ...patch };
		deps.changed(state);
	};

	/** A failure's words; plain ones when wording it throws. */
	const describe = (e: unknown) =>
		describedOr('diagnostics: a failure could not be worded', deps.describe, e);

	/** Runs `body` holding `busy`, unless another action is out. The page
	 *  holds no promise of an action: a throw in a step of it (handing a
	 *  state to the page included) is logged, `busy` goes all the same,
	 *  and the action resolves. */
	async function exclusive(start: Partial<DiagnosticsState>, body: () => Promise<void>) {
		if (state.busy) return;
		await settleOnThrow('diagnostics: an action could not finish', async () => {
			try {
				set({ ...start, busy: true });
				await body();
			} finally {
				// `set` writes the state before it tells the page, so busy is
				// down even when telling the page throws.
				set({ busy: false });
			}
		});
	}

	return {
		get state() {
			return state;
		},
		refresh: () =>
			exclusive({ infoError: null, historyError: null, historyClearError: null }, async () => {
				try {
					const info: unknown = await deps.appInfo();
					if (!isAppInfo(info)) throw new Error('app info the page cannot read');
					set({ info });
				} catch (e) {
					set({ infoError: describe(e) });
				}
				try {
					const history: unknown = await deps.historyList();
					if (!isHistory(history)) throw new Error('a history the page cannot read');
					set({ history });
				} catch (e) {
					set({ historyError: describe(e) });
				}
			}),
		clearHistory: () =>
			exclusive({ historyClearError: null }, async () => {
				try {
					await deps.historyClear();
					set({ history: [], historyError: null });
				} catch (e) {
					set({ historyClearError: describe(e) });
				}
			}),
		clearCache: () =>
			exclusive({ cacheCleared: false, cacheError: null }, async () => {
				try {
					await deps.metaCacheClear();
					set({ cacheCleared: true });
				} catch (e) {
					set({ cacheError: describe(e) });
				}
			})
	};
}

/** App info as the page reads it: an object, whose removed paths, if
 *  it has any, are a list of text, each a key of the list the page
 *  shows them in. */
function isAppInfo(info: unknown): info is AppInfo {
	if (!isRecord(info)) return false;
	const paths = info.removed_legacy_paths;
	return paths === undefined || paths === null || isListOf(paths, (p) => typeof p === 'string');
}

/** The history as the page reads it: a list of rows, each with its id
 *  as text. */
function isHistory(history: unknown): history is HistoryEntry[] {
	return isListOf(history, (row) => isRecord(row) && typeof row.id === 'string');
}
