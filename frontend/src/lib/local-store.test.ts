// A local-storage write the storage refuses is said in the log — once
// each time a key starts refusing — and nowhere on screen. Every key the
// app keeps the viewer's own state under writes through it.

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { __resetLocalStoreForTests, storeLocally } from './local-store';
import { saveRowPrefs, ROW_PREFS_DEFAULT } from './rows/prefs';
import { saveHeroPrefs, HERO_PREFS_DEFAULT } from './hero/prefs';
import { saveStartLook } from './play/start-look';
import { rememberAudio } from './play/audio-choice';
import { rememberCaption } from './play/caption-choice';
import { applyChoice, rememberChoice } from './versions/version-choice';
import { store as storeServed } from './versions/served-copy-store';
import { store as storePositions } from './play/watch-position-storage';
import { saveRecents } from './topbar/recent-searches';
import { toastStore } from './toasts/store.svelte';

/** A storage past its quota: reads nothing, refuses every write. */
function full() {
	return {
		getItem: () => null,
		setItem: vi.fn<(key: string, value: string) => void>(() => {
			throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
		})
	};
}

let warn: MockInstance<typeof console.warn>;

beforeEach(() => {
	__resetLocalStoreForTests();
	warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
	vi.restoreAllMocks();
});

const lines = (): string[] => warn.mock.calls.map((c) => String(c[0]));

describe('storeLocally', () => {
	it('writes the value and says it took it', () => {
		const data = new Map<string, string>();
		const storage = { setItem: (k: string, v: string) => void data.set(k, v) };
		expect(storeLocally(storage, 'k', 'v')).toBe(true);
		expect(data.get('k')).toBe('v');
		expect(warn).not.toHaveBeenCalled();
	});

	it('says a refused write did not take, naming the key and the refusal in the log', () => {
		expect(storeLocally(full(), 'ani-gui.k', 'v')).toBe(false);
		expect(lines()).toEqual(['local storage: ani-gui.k was not saved: QuotaExceededError']);
	});

	it('logs a key that keeps refusing once, and again once it refuses after taking a write', () => {
		const refusing = full();
		storeLocally(refusing, 'a', '1');
		storeLocally(refusing, 'a', '2');
		storeLocally(refusing, 'b', '1');
		expect(lines()).toHaveLength(2);
		storeLocally({ setItem: () => {} }, 'a', '3');
		storeLocally(refusing, 'a', '4');
		expect(lines()).toHaveLength(3);
	});

	it('takes nothing with no storage, and logs nothing', () => {
		expect(storeLocally(null, 'k', 'v')).toBe(false);
		expect(warn).not.toHaveBeenCalled();
	});

	it('logs what was thrown when it is not an error', () => {
		const odd = {
			setItem: () => {
				throw 'nope';
			}
		};
		storeLocally(odd, 'k', 'v');
		expect(lines()).toEqual(['local storage: k was not saved: nope']);
	});
});

// Every key the viewer's own state lives under: a refusal reaches the
// log, and never the screen.
describe('the keys of the viewer’s own state, refused', () => {
	const cases: [string, (storage: ReturnType<typeof full>) => void, string][] = [
		['row looks', (s) => saveRowPrefs(s, ROW_PREFS_DEFAULT), 'ani-gui:row-style'],
		['hero framing', (s) => saveHeroPrefs(s, HERO_PREFS_DEFAULT), 'ani-gui:hero-framing'],
		['player start look', (s) => saveStartLook(s, 'card'), 'ani-gui:player-start-look'],
		['audio picks', (s) => rememberAudio('1', 'dub', s), 'ani-gui.audio-choices'],
		['caption picks', (s) => rememberCaption('1', 'sub', 'en', s), 'ani-gui.caption-choices'],
		['version picks', (s) => rememberChoice('1', 'standard', s), 'ani-gui.version-choices'],
		[
			'version pick of the default',
			(s) => applyChoice('1', 'uncensored', s, undefined),
			'ani-gui.version-choices'
		],
		['served copies', (s) => storeServed([['1', 'sub', '', '', '']], s), 'ani-gui.served-copies'],
		['resume positions', (s) => storePositions(s, [['1:2', 30]]), 'ani-gui.watch-positions'],
		['recent searches', (s) => saveRecents(s, ['bebop']), 'ani-gui:recent-searches']
	];

	it.each(cases)('%s', (_name, write, key) => {
		const storage = full();
		write(storage);
		expect(storage.setItem).toHaveBeenCalled();
		expect(lines().some((l) => l.startsWith(`local storage: ${key}`))).toBe(true);
		expect(toastStore.items).toEqual([]);
	});
});
