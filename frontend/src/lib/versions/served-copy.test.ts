import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rememberChoice, type ChoiceStorage } from './version-choice';
import {
	MAX_SERVED,
	askedCopy,
	rememberServedCopy,
	rememberServedOnce,
	servedCopy
} from './served-copy';

/** An in-memory storage. */
function memory(initial: Record<string, string> = {}): ChoiceStorage {
	const data = new Map(Object.entries(initial));
	return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

/** Windows launched with the video sources on, and off. */
const on = { aniGui: { flags: { video_sources: true } } };
const off = { aniGui: { flags: {} } };

/** A storage whose every access throws, as a blocked one does. */
const throwing: ChoiceStorage = {
	getItem: () => {
		throw new Error('blocked');
	},
	setItem: () => {
		throw new Error('blocked');
	}
};

describe('the copy a show was last served in', () => {
	it('is kept per show and audio, the numbered copy as null', () => {
		const storage = memory();
		expect(servedCopy('1', 'sub', storage, on)).toBeUndefined();
		expect(rememberServedCopy('1', 'sub', 'uncensored', storage, on)).toBe(true);
		expect(rememberServedCopy('1', 'dub', null, storage, on)).toBe(true);
		expect(servedCopy('1', 'sub', storage, on)).toBe('uncensored');
		expect(servedCopy('1', 'dub', storage, on)).toBeNull();
		expect(servedCopy('2', 'sub', storage, on)).toBeUndefined();
		// The last play's copy replaces what was kept.
		rememberServedCopy('1', 'sub', null, storage, on);
		expect(servedCopy('1', 'sub', storage, on)).toBeNull();
	});

	it('keeps the most recent shows, the oldest going first', () => {
		const storage = memory();
		for (let i = 0; i <= MAX_SERVED; i += 1)
			rememberServedCopy(String(i), 'sub', null, storage, on);
		expect(servedCopy('0', 'sub', storage, on)).toBeUndefined();
		expect(servedCopy('1', 'sub', storage, on)).toBeNull();
		expect(servedCopy(String(MAX_SERVED), 'sub', storage, on)).toBeNull();
	});

	it('reads a refused or corrupt storage as nothing kept', () => {
		expect(rememberServedCopy('1', 'sub', 'uncensored', throwing, on)).toBe(false);
		expect(servedCopy('1', 'sub', throwing, on)).toBeUndefined();
		expect(rememberServedCopy('1', 'sub', 'uncensored', null, on)).toBe(false);
		expect(servedCopy('1', 'sub', null, on)).toBeUndefined();
		const corrupt = memory({ 'ani-gui.served-copies': '{not json' });
		expect(servedCopy('1', 'sub', corrupt, on)).toBeUndefined();
		const odd = memory({ 'ani-gui.served-copies': JSON.stringify([['1', 'sub', 7], 'x']) });
		expect(servedCopy('1', 'sub', odd, on)).toBeUndefined();
		const notList = memory({ 'ani-gui.served-copies': JSON.stringify({ 1: 'uncensored' }) });
		expect(servedCopy('1', 'sub', notList, on)).toBeUndefined();
	});
});

describe('the copy a steps question names', () => {
	it('is the copy the last play was served in, whatever was chosen', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', null, storage, on);
		expect(askedCopy('1', 'sub', 'uncensored', storage, on)).toBeUndefined();
		rememberServedCopy('1', 'sub', 'uncensored', storage, on);
		expect(askedCopy('1', 'sub', undefined, storage, on)).toBe('uncensored');
	});

	it('is the copy chosen while nothing is kept, or the audio is not known', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', null, storage, on);
		expect(askedCopy('1', 'dub', 'uncensored', storage, on)).toBe('uncensored');
		expect(askedCopy('1', null, 'uncensored', storage, on)).toBe('uncensored');
		expect(askedCopy('2', 'sub', undefined, storage, on)).toBeUndefined();
	});
});

describe('with the switch off', () => {
	it('a play keeps nothing, and a question names the copy chosen', () => {
		const storage = memory();
		expect(rememberServedCopy('1', 'sub', 'uncensored', storage, off)).toBe(false);
		expect(rememberServedCopy('1', 'sub', 'uncensored', storage, undefined)).toBe(false);
		expect(servedCopy('1', 'sub', storage, on)).toBeUndefined();
		expect(askedCopy('1', 'sub', 'uncensored', storage, on)).toBe('uncensored');
	});

	it('reads nothing a launch with the switch on kept, and a question names the copy chosen', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', 'uncensored', storage, on);
		expect(servedCopy('1', 'sub', storage, off)).toBeUndefined();
		expect(servedCopy('1', 'sub', storage, undefined)).toBeUndefined();
		expect(askedCopy('1', 'sub', undefined, storage, off)).toBeUndefined();
		expect(askedCopy('1', 'sub', 'standard', storage, off)).toBe('standard');
		expect(servedCopy('1', 'sub', storage, on)).toBe('uncensored');
	});
});

describe("the window's own storage", () => {
	const g = globalThis as { localStorage?: unknown };
	let saved: PropertyDescriptor | undefined;
	beforeEach(() => {
		saved = Object.getOwnPropertyDescriptor(g, 'localStorage');
	});
	afterEach(() => {
		if (saved) Object.defineProperty(g, 'localStorage', saved);
		else delete g.localStorage;
	});

	it('keeps and reads the copies served by default', () => {
		Object.defineProperty(g, 'localStorage', { configurable: true, value: memory() });
		expect(rememberServedCopy('1', 'sub', 'uncensored', undefined, on)).toBe(true);
		expect(servedCopy('1', 'sub', undefined, on)).toBe('uncensored');
		expect(askedCopy('1', 'sub', undefined, undefined, on)).toBe('uncensored');
	});

	it('reads as nothing kept when the window refuses its storage', () => {
		Object.defineProperty(g, 'localStorage', {
			configurable: true,
			get() {
				throw new Error('SecurityError');
			}
		});
		expect(rememberServedCopy('1', 'sub', 'uncensored', undefined, on)).toBe(false);
		expect(servedCopy('1', 'sub', undefined, on)).toBeUndefined();
	});
});

describe('a choice made after a play', () => {
	it('drops the copy that play was served in, which a play of the new choice may not be', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', 'uncensored', storage, on);
		rememberChoice('1', 'standard', storage);
		expect(servedCopy('1', 'sub', storage, on)).toBeUndefined();
		expect(askedCopy('1', 'sub', 'standard', storage, on)).toBe('standard');
	});

	it('keeps it when the choice was in force at that play', () => {
		const storage = memory();
		rememberChoice('1', 'uncensored', storage);
		rememberServedCopy('1', 'sub', null, storage, on);
		expect(servedCopy('1', 'sub', storage, on)).toBeNull();
		expect(askedCopy('1', 'sub', 'uncensored', storage, on)).toBeUndefined();
	});
});

describe('a play opened again', () => {
	it('keeps nothing more, so a choice made since stands', () => {
		const storage = memory();
		expect(rememberServedOnce('play-a', '1', 'sub', 'uncensored', storage, on)).toBe(true);
		rememberChoice('1', 'standard', storage);
		// The player at the same play's address again: the copy chosen
		// at that play was not the one chosen now.
		expect(rememberServedOnce('play-a', '1', 'sub', 'uncensored', storage, on)).toBe(false);
		expect(servedCopy('1', 'sub', storage, on)).toBeUndefined();
		// Another play keeps what it was served in.
		expect(rememberServedOnce('play-b', '1', 'sub', null, storage, on)).toBe(true);
		expect(servedCopy('1', 'sub', storage, on)).toBeNull();
	});
});

describe('the copy chosen when a play was asked', () => {
	it('is what a kept copy stands by, when the keep is told it', () => {
		const storage = memory();
		rememberChoice('1', 'standard', storage);
		rememberServedCopy('1', 'sub', 'uncensored', storage, on, 'play-c', 'uncensored');
		expect(servedCopy('1', 'sub', storage, on)).toBeUndefined();
		rememberChoice('1', 'uncensored', storage);
		expect(servedCopy('1', 'sub', storage, on)).toBe('uncensored');
		// None chosen at that play.
		rememberServedCopy('2', 'sub', null, storage, on, 'play-d', null);
		expect(servedCopy('2', 'sub', storage, on)).toBeNull();
	});
});
