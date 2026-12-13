import { describe, expect, it } from 'vitest';
import type { ChoiceStorage } from './version-choice';
import { MAX_SERVED, askedCopy, rememberServedCopy, servedCopy } from './served-copy';

/** An in-memory storage. */
function memory(initial: Record<string, string> = {}): ChoiceStorage {
	const data = new Map(Object.entries(initial));
	return { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
}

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
		expect(servedCopy('1', 'sub', storage)).toBeUndefined();
		expect(rememberServedCopy('1', 'sub', 'uncensored', storage)).toBe(true);
		expect(rememberServedCopy('1', 'dub', null, storage)).toBe(true);
		expect(servedCopy('1', 'sub', storage)).toBe('uncensored');
		expect(servedCopy('1', 'dub', storage)).toBeNull();
		expect(servedCopy('2', 'sub', storage)).toBeUndefined();
		// The last play's copy replaces what was kept.
		rememberServedCopy('1', 'sub', null, storage);
		expect(servedCopy('1', 'sub', storage)).toBeNull();
	});

	it('keeps the most recent shows, the oldest going first', () => {
		const storage = memory();
		for (let i = 0; i <= MAX_SERVED; i += 1) rememberServedCopy(String(i), 'sub', null, storage);
		expect(servedCopy('0', 'sub', storage)).toBeUndefined();
		expect(servedCopy('1', 'sub', storage)).toBeNull();
		expect(servedCopy(String(MAX_SERVED), 'sub', storage)).toBeNull();
	});

	it('reads a refused or corrupt storage as nothing kept', () => {
		expect(rememberServedCopy('1', 'sub', 'uncensored', throwing)).toBe(false);
		expect(servedCopy('1', 'sub', throwing)).toBeUndefined();
		expect(rememberServedCopy('1', 'sub', 'uncensored', null)).toBe(false);
		expect(servedCopy('1', 'sub', null)).toBeUndefined();
		const corrupt = memory({ 'ani-gui.served-copies': '{not json' });
		expect(servedCopy('1', 'sub', corrupt)).toBeUndefined();
		const odd = memory({ 'ani-gui.served-copies': JSON.stringify([['1', 'sub', 7], 'x']) });
		expect(servedCopy('1', 'sub', odd)).toBeUndefined();
	});
});

describe('the copy a steps question names', () => {
	it('is the copy the last play was served in, whatever was chosen', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', null, storage);
		expect(askedCopy('1', 'sub', 'uncensored', storage)).toBeUndefined();
		rememberServedCopy('1', 'sub', 'uncensored', storage);
		expect(askedCopy('1', 'sub', undefined, storage)).toBe('uncensored');
	});

	it('is the copy chosen while nothing is kept, or the audio is not known', () => {
		const storage = memory();
		rememberServedCopy('1', 'sub', null, storage);
		expect(askedCopy('1', 'dub', 'uncensored', storage)).toBe('uncensored');
		expect(askedCopy('1', null, 'uncensored', storage)).toBe('uncensored');
		expect(askedCopy('2', 'sub', undefined, storage)).toBeUndefined();
	});
});
