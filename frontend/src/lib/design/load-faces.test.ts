// The first page is drawn in the app's own faces, not in a fallback
// they replace a moment later.
//
// A face declared with @font-face loads only once text needs it, so
// the first layout is the fallback's; the face swaps in after. Text
// would reflow under the reader, and whatever the page measured in that
// first layout would stay measured in a face no longer drawn: the top
// bar's fold ($lib/topbar/fold-action), a title's cut tooltip
// ($lib/cut-tooltip) and the account chip's tooltip hear a change of
// the row's text or size, not a face landing. So the client hook starts
// every declared face loading before the first render and waits for
// them: the files are on the machine, so that takes a moment.
//
// It waits for no longer than a bound. A face that fails to load, or
// never answers, must not keep the app from starting: the page is then
// drawn in the fallback chain the tokens name, as it was before the
// faces shipped.

import { afterEach, describe, expect, test, vi } from 'vitest';
import { loadFaces, type FaceSet } from './load-faces';

type Status = 'unloaded' | 'loading' | 'loaded' | 'error';

function face(status: Status, settle: 'load' | 'fail' | 'never' = 'load') {
	const f = {
		status,
		loads: 0,
		load: () => {
			f.loads += 1;
			if (settle === 'never') return new Promise<never>(() => {});
			f.status = settle === 'load' ? 'loaded' : 'error';
			return settle === 'load' ? Promise.resolve(f) : Promise.reject(new Error('bad face'));
		}
	};
	return f;
}

const set = (faces: ReturnType<typeof face>[]): FaceSet => ({
	forEach: (fn) => faces.forEach((f) => fn(f))
});

afterEach(() => {
	vi.useRealTimers();
});

describe('loadFaces', () => {
	test('starts every face that has not loaded and settles once they have', async () => {
		const faces = [face('unloaded'), face('unloaded'), face('loaded')];
		await loadFaces(set(faces), 1000);
		expect(faces.map((f) => f.loads)).toEqual([1, 1, 0]);
		expect(faces.every((f) => f.status === 'loaded')).toBe(true);
	});

	test('a face that fails to load does not keep the app from starting', async () => {
		const faces = [face('unloaded', 'fail'), face('unloaded')];
		await expect(loadFaces(set(faces), 1000)).resolves.toBeUndefined();
		expect(faces[1].status).toBe('loaded');
	});

	test('a face that never answers is waited for no longer than the bound', async () => {
		vi.useFakeTimers();
		let done = false;
		const waiting = loadFaces(set([face('unloaded', 'never')]), 1000).then(() => (done = true));
		await vi.advanceTimersByTimeAsync(999);
		expect(done).toBe(false);
		await vi.advanceTimersByTimeAsync(1);
		await waiting;
		expect(done).toBe(true);
	});

	test('a page with no faces to load (or no face set at all) starts at once', async () => {
		await expect(loadFaces(set([]), 1000)).resolves.toBeUndefined();
		await expect(loadFaces(undefined, 1000)).resolves.toBeUndefined();
	});
});

describe('the client hook', () => {
	test('waits for the document’s faces before the first render', async () => {
		const faces = [face('unloaded'), face('unloaded')];
		vi.resetModules();
		vi.stubGlobal('window', { aniGui: { getConfigLocale: () => null } });
		vi.stubGlobal('document', {
			documentElement: { lang: '', dir: '' },
			fonts: set(faces)
		});
		try {
			const hooks = await import('../../hooks.client');
			expect(typeof hooks.init).toBe('function');
			await hooks.init();
			expect(faces.map((f) => f.status)).toEqual(['loaded', 'loaded']);
		} finally {
			vi.unstubAllGlobals();
		}
	});
});
