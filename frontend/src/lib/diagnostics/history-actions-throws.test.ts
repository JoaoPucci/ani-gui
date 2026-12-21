// A Diagnostics action the page starts without holding its promise
// (`void actions.refresh()`, a button's click) settles when a step of
// it throws: the failure is shown in plain words when wording it
// throws, the busy flag that refuses every other action is let go, the
// throw is logged once, and nothing rejects.
import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { AppInfo, HistoryEntry } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import {
	createDiagnosticsActions,
	type DiagnosticsDeps,
	type DiagnosticsState
} from './history-actions';
import { appInfoAnswer } from '$lib/testing/wire-answers';

afterEach(() => vi.restoreAllMocks());

const INFO = appInfoAnswer({ version: '1.0.0' });
const ROW: HistoryEntry = { id: 'allanime-1', ep_no: '3', title: 'Cowboy Bebop' };

function deps(
	over: Partial<DiagnosticsDeps> = {}
): DiagnosticsDeps & { states: DiagnosticsState[] } {
	const states: DiagnosticsState[] = [];
	return {
		appInfo: async () => INFO as AppInfo,
		historyList: async () => [ROW],
		historyClear: async () => {},
		metaCacheClear: async () => {},
		describe: (e) => (e as Error).message,
		changed: (s) => states.push(s),
		...over,
		states
	};
}

const down = (what: string) => async () => {
	throw new Error(`${what} down`);
};
const wordingThrows = () => {
	throw new Error('wording threw');
};

describe('a Diagnostics action whose wording throws', () => {
	it('shows each failure of a refresh in plain words, reads the history too, and lets busy go', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const list = vi.fn(down('list'));
		const d = deps({ appInfo: down('info'), historyList: list, describe: wordingThrows });
		const actions = createDiagnosticsActions(d);
		await expect(actions.refresh()).resolves.toBeUndefined();
		expect(list).toHaveBeenCalledTimes(1);
		expect(actions.state.infoError).toBe(m.errors_reason_generic());
		expect(actions.state.historyError).toBe(m.errors_reason_generic());
		expect(actions.state.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(2);
	});

	it('shows a failed clear in plain words and lets busy go', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deps({ historyClear: down('clear'), describe: wordingThrows });
		const actions = createDiagnosticsActions(d);
		await expect(actions.clearHistory()).resolves.toBeUndefined();
		expect(actions.state.historyClearError).toBe(m.errors_reason_generic());
		expect(actions.state.busy).toBe(false);
	});

	it('shows a failed cache clear in plain words and lets busy go', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const d = deps({ metaCacheClear: down('cache'), describe: wordingThrows });
		const actions = createDiagnosticsActions(d);
		await expect(actions.clearCache()).resolves.toBeUndefined();
		expect(actions.state.cacheError).toBe(m.errors_reason_generic());
		expect(actions.state.busy).toBe(false);
	});
});

describe('a Diagnostics action whose hand-off to the page throws', () => {
	it('lets busy go when telling the page it started throws, logged once, so the next action runs', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('changed threw');
		let breakNext = true;
		const clear = vi.fn(async () => {});
		const d = deps({
			historyClear: clear,
			changed: () => {
				if (breakNext) {
					breakNext = false;
					throw thrown;
				}
			}
		});
		const actions = createDiagnosticsActions(d);
		await expect(actions.refresh()).resolves.toBeUndefined();
		expect(actions.state.busy).toBe(false);
		expect(logged.mock.calls.filter((c) => c.includes(thrown))).toHaveLength(1);
		await actions.clearHistory();
		expect(clear).toHaveBeenCalledTimes(1);
	});

	it('never rejects and never leaves busy set, whichever hand-off throws (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<'refresh' | 'clearHistory' | 'clearCache'>(
					'refresh',
					'clearHistory',
					'clearCache'
				),
				fc.nat({ max: 6 }),
				fc.boolean(),
				async (action, breakAt, failing) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						let calls = 0;
						const d = deps({
							changed: () => {
								if (calls++ === breakAt) throw new Error('changed threw');
							},
							...(failing
								? {
										appInfo: down('info'),
										historyList: down('list'),
										historyClear: down('clear'),
										metaCacheClear: down('cache'),
										describe: wordingThrows
									}
								: {})
						});
						const actions = createDiagnosticsActions(d);
						await expect(actions[action]()).resolves.toBeUndefined();
						expect(actions.state.busy).toBe(false);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
