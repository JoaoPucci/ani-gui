import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import type { AppInfo, HistoryEntry } from '$lib/api';
import {
	createDiagnosticsActions,
	INITIAL_DIAGNOSTICS,
	type DiagnosticsDeps,
	type DiagnosticsState
} from './history-actions';

import { appInfoAnswer } from '$lib/testing/wire-answers';
const INFO = appInfoAnswer({ version: '1.0.0' });
const ROW: HistoryEntry = { id: 'allanime-1', ep_no: '3', title: 'Cowboy Bebop' };

/** A backend whose answers the test sets per call, and which can hold
 *  a call until released. */
function backend() {
	const answers = { info: true, list: true, clear: true, cache: true };
	/** What the reads answer when they land: the backend's answers,
	 *  unless a test sets one it never sends. */
	const values: { info: unknown; list: unknown } = { info: INFO, list: [ROW] };
	const calls: string[] = [];
	let hold: Promise<void> | null = null;
	const states: DiagnosticsState[] = [];
	const answer = async <T>(name: string, ok: boolean, value: T): Promise<T> => {
		calls.push(name);
		if (hold) await hold;
		if (!ok) throw new Error(`${name} down`);
		return value;
	};
	const deps: DiagnosticsDeps = {
		appInfo: () => answer('info', answers.info, values.info as AppInfo),
		historyList: () => answer('list', answers.list, values.list as HistoryEntry[]),
		historyClear: () => answer('clear', answers.clear, undefined),
		metaCacheClear: () => answer('cache', answers.cache, undefined),
		describe: (e) => (e as Error).message,
		changed: (s) => states.push(s)
	};
	return {
		answers,
		values,
		calls,
		states,
		deps,
		holdNext() {
			let release: () => void = () => {};
			hold = new Promise<void>((r) => (release = r));
			return () => {
				hold = null;
				release();
			};
		}
	};
}

describe('createDiagnosticsActions', () => {
	test('starts with nothing loaded and nothing out', () => {
		const b = backend();
		expect(createDiagnosticsActions(b.deps).state).toEqual(INITIAL_DIAGNOSTICS);
	});

	test('a refresh loads app info and the list, holding busy while it reads', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		const release = b.holdNext();
		const done = a.refresh();
		expect(a.state.busy).toBe(true);
		release();
		await done;
		expect(a.state).toMatchObject({ info: INFO, history: [ROW], busy: false });
		expect(b.states[b.states.length - 1]).toBe(a.state);
	});

	test('a refresh whose reads fail shows each failure, and keeps what it had', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		await a.refresh();
		b.answers.info = false;
		b.answers.list = false;
		await a.refresh();
		expect(a.state).toMatchObject({
			info: INFO,
			infoError: 'info down',
			history: [ROW],
			historyError: 'list down',
			busy: false
		});
	});

	test('a refresh takes down an earlier clear’s failure and an earlier load’s', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		b.answers.list = false;
		await a.refresh();
		b.answers.clear = false;
		await a.clearHistory();
		expect(a.state.historyClearError).toBe('clear down');
		b.answers.list = true;
		await a.refresh();
		expect(a.state).toMatchObject({ history: [ROW], historyError: null, historyClearError: null });
	});

	test('a refresh that fails shows the load’s failure in place of the clear’s', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		await a.refresh();
		b.answers.clear = false;
		await a.clearHistory();
		b.answers.list = false;
		await a.refresh();
		expect(a.state).toMatchObject({ historyError: 'list down', historyClearError: null });
	});

	test('a clear that lands empties the list and takes a load’s failure down', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		b.answers.list = false;
		await a.refresh();
		await a.clearHistory();
		expect(a.state).toMatchObject({ history: [], historyError: null, historyClearError: null });
	});

	test('a clear that fails keeps the list, and a load’s failure while there is no list', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		await a.refresh();
		b.answers.clear = false;
		await a.clearHistory();
		expect(a.state).toMatchObject({ history: [ROW], historyClearError: 'clear down' });

		const c = backend();
		const fresh = createDiagnosticsActions(c.deps);
		c.answers.list = false;
		await fresh.refresh();
		c.answers.clear = false;
		await fresh.clearHistory();
		expect(fresh.state).toMatchObject({
			history: null,
			historyError: 'list down',
			historyClearError: 'clear down'
		});
	});

	test('a clear takes its own earlier failure down as it starts', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		await a.refresh();
		b.answers.clear = false;
		await a.clearHistory();
		const release = b.holdNext();
		const done = a.clearHistory();
		expect(a.state).toMatchObject({ historyClearError: null, busy: true });
		release();
		await done;
	});

	test('the cache clear keeps its own outcome, taken down when it starts again', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		await a.clearCache();
		expect(a.state).toMatchObject({ cacheCleared: true, cacheError: null });
		b.answers.cache = false;
		const release = b.holdNext();
		const done = a.clearCache();
		expect(a.state).toMatchObject({ cacheCleared: false, cacheError: null });
		release();
		await done;
		expect(a.state).toMatchObject({ cacheCleared: false, cacheError: 'cache down' });
	});

	test('an action asked for while another is out starts nothing', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		const release = b.holdNext();
		const refreshing = a.refresh();
		await a.clearHistory();
		await a.clearCache();
		await a.refresh();
		release();
		await refreshing;
		expect(b.calls).toEqual(['info', 'list']);
		expect(a.state.history).toEqual([ROW]);
	});

	test('busy is released when an action fails', async () => {
		const b = backend();
		const a = createDiagnosticsActions(b.deps);
		b.answers.clear = false;
		await a.clearHistory();
		expect(a.state.busy).toBe(false);
	});
});

type Step =
	| { kind: 'refresh'; info: boolean; list: boolean }
	| { kind: 'clear'; ok: boolean }
	| { kind: 'cache'; ok: boolean };

const step: fc.Arbitrary<Step> = fc.oneof(
	fc.record({ kind: fc.constant('refresh' as const), info: fc.boolean(), list: fc.boolean() }),
	fc.record({ kind: fc.constant('clear' as const), ok: fc.boolean() }),
	fc.record({ kind: fc.constant('cache' as const), ok: fc.boolean() })
);

describe('createDiagnosticsActions — answers the backend never sends', () => {
	// The page keys the removed paths by the path, and Svelte throws on
	// a repeated key, in a release build too: two equal paths throw, and
	// a path that is not text is no answer the backend sends. A row of
	// null throws as the page reads the row, and a row is shown by its
	// id, which the backend always sends as text.
	const UNREADABLE_INFO: unknown[] = [
		null,
		'0.18.0',
		7,
		[INFO],
		{ ...INFO, removed_legacy_paths: '/home/u/.cache/ani-gui/ani-cli' },
		{ ...INFO, removed_legacy_paths: [null, null] },
		{ ...INFO, removed_legacy_paths: [7] },
		{ ...INFO, removed_legacy_paths: { length: 2 } }
	];
	const UNREADABLE_LIST: unknown[] = [
		null,
		'allanime-1',
		{},
		{ length: 2 },
		[null],
		[{}, {}],
		[ROW, null],
		[{ ...ROW, id: 7 }]
	];

	test('a refresh shows app info it cannot read as a failed read, and keeps what it had', async () => {
		for (const value of UNREADABLE_INFO) {
			const b = backend();
			const a = createDiagnosticsActions(b.deps);
			b.values.info = value;
			await a.refresh();
			expect(a.state.info, JSON.stringify(value)).toBeNull();
			expect(a.state.infoError, JSON.stringify(value)).toEqual(expect.any(String));
			b.values.info = INFO;
			await a.refresh();
			b.values.info = value;
			await a.refresh();
			expect(a.state.info, JSON.stringify(value)).toBe(INFO);
			expect(a.state.infoError, JSON.stringify(value)).toEqual(expect.any(String));
			// The list is read all the same.
			expect(a.state).toMatchObject({ history: [ROW], historyError: null });
		}
	});

	test('a refresh shows a history it cannot read as a failed read, and keeps what it had', async () => {
		for (const value of UNREADABLE_LIST) {
			const b = backend();
			const a = createDiagnosticsActions(b.deps);
			b.values.list = value;
			await a.refresh();
			expect(a.state.history, JSON.stringify(value)).toBeNull();
			expect(a.state.historyError, JSON.stringify(value)).toEqual(expect.any(String));
			b.values.list = [ROW];
			await a.refresh();
			b.values.list = value;
			await a.refresh();
			expect(a.state.history, JSON.stringify(value)).toEqual([ROW]);
			expect(a.state.historyError, JSON.stringify(value)).toEqual(expect.any(String));
			expect(a.state).toMatchObject({ info: INFO, infoError: null });
		}
	});

	test('app info without removed paths, and an empty history, are read', async () => {
		for (const removed of [undefined, null, []]) {
			const b = backend();
			const a = createDiagnosticsActions(b.deps);
			const info = { ...INFO, removed_legacy_paths: removed };
			if (removed === undefined) delete (info as Partial<AppInfo>).removed_legacy_paths;
			b.values.info = info;
			b.values.list = [];
			await a.refresh();
			expect(a.state).toMatchObject({ info, infoError: null, history: [], historyError: null });
		}
	});

	test('keeps an answer exactly when the page can read it', async () => {
		const isObject = (v: unknown): v is Record<string, unknown> =>
			typeof v === 'object' && v !== null && !Array.isArray(v);
		// Readable app info: an object, whose removed paths are absent,
		// none, or a list of text.
		const readableInfo = (v: unknown) =>
			isObject(v) &&
			(v.removed_legacy_paths === undefined ||
				v.removed_legacy_paths === null ||
				(Array.isArray(v.removed_legacy_paths) &&
					v.removed_legacy_paths.every((p) => typeof p === 'string')));
		// A readable history: a list of rows, each an object with its id
		// as text.
		const readableList = (v: unknown) =>
			Array.isArray(v) && v.every((r) => isObject(r) && typeof r.id === 'string');
		const nearInfo = fc.oneof(
			fc.anything(),
			fc.record(
				{
					version: fc.anything(),
					removed_legacy_paths: fc.oneof(
						fc.array(fc.string(), { maxLength: 3 }),
						fc.array(fc.anything(), { maxLength: 3 }),
						fc.anything()
					)
				},
				{ requiredKeys: [] }
			)
		);
		const row = fc.oneof(
			fc.anything(),
			fc.record(
				{ id: fc.oneof(fc.string(), fc.anything()), title: fc.anything() },
				{ requiredKeys: [] }
			)
		);
		const nearList = fc.oneof(fc.anything(), fc.array(row, { maxLength: 3 }));
		let infoRead = 0;
		let pathsRead = 0;
		let listRead = 0;
		let rowsRead = 0;
		await fc.assert(
			fc.asyncProperty(nearInfo, nearList, async (info, list) => {
				const b = backend();
				const a = createDiagnosticsActions(b.deps);
				b.values.info = info;
				b.values.list = list;
				await a.refresh();
				if (readableInfo(info)) {
					infoRead += 1;
					if (((info as AppInfo).removed_legacy_paths?.length ?? 0) > 0) pathsRead += 1;
					expect(a.state).toMatchObject({ info, infoError: null });
				} else {
					expect(a.state.info).toBeNull();
					expect(a.state.infoError).toEqual(expect.any(String));
				}
				if (readableList(list)) {
					listRead += 1;
					if ((list as unknown[]).length > 0) rowsRead += 1;
					expect(a.state).toMatchObject({ history: list, historyError: null });
				} else {
					expect(a.state.history).toBeNull();
					expect(a.state.historyError).toEqual(expect.any(String));
				}
			}),
			{ numRuns: 300 }
		);
		expect(infoRead, 'the property reached app info it reads').toBeGreaterThan(0);
		expect(pathsRead, 'the property reached app info with removed paths').toBeGreaterThan(0);
		expect(listRead, 'the property reached a history it reads').toBeGreaterThan(0);
		expect(rowsRead, 'the property reached a history with rows').toBeGreaterThan(0);
	});
});

describe('createDiagnosticsActions — property', () => {
	test('over any run of refreshes, clears and cache clears, the page shows what the last action left', async () => {
		await fc.assert(
			fc.asyncProperty(fc.array(step, { maxLength: 12 }), async (steps) => {
				const b = backend();
				const a = createDiagnosticsActions(b.deps);
				// A model of what should be on show.
				let info: AppInfo | null = null;
				let infoError: string | null = null;
				let history: HistoryEntry[] | null = null;
				let historyError: string | null = null;
				let clearError: string | null = null;
				let cacheCleared = false;
				let cacheError: string | null = null;
				for (const s of steps) {
					if (s.kind === 'refresh') {
						b.answers.info = s.info;
						b.answers.list = s.list;
						await a.refresh();
						clearError = null;
						infoError = s.info ? null : 'info down';
						if (s.info) info = INFO;
						historyError = s.list ? null : 'list down';
						if (s.list) history = [ROW];
					} else if (s.kind === 'clear') {
						b.answers.clear = s.ok;
						await a.clearHistory();
						if (s.ok) {
							history = [];
							historyError = null;
							clearError = null;
						} else clearError = 'clear down';
					} else {
						b.answers.cache = s.ok;
						await a.clearCache();
						cacheCleared = s.ok;
						cacheError = s.ok ? null : 'cache down';
					}
					expect(a.state).toMatchObject({
						info,
						infoError,
						history,
						historyError,
						historyClearError: clearError,
						cacheCleared,
						cacheError,
						busy: false
					});
				}
			})
		);
	});

	test('however the actions overlap, only the first one out runs', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('refresh', 'clear', 'cache'), { minLength: 1, maxLength: 6 }),
				async (kinds) => {
					const b = backend();
					const a = createDiagnosticsActions(b.deps);
					const release = b.holdNext();
					const run = (k: string) =>
						k === 'refresh' ? a.refresh() : k === 'clear' ? a.clearHistory() : a.clearCache();
					const all = kinds.map(run);
					release();
					await Promise.all(all);
					const first = kinds[0];
					const expected = first === 'refresh' ? ['info', 'list'] : [first];
					expect(b.calls).toEqual(expected);
					expect(a.state.busy).toBe(false);
				}
			)
		);
	});
});
