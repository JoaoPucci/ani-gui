import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { VERSION_KINDS, type VersionInfo } from '$lib/api';
import {
	MAX_CHOICES,
	applyChoice,
	defaultStorage,
	rememberChoice,
	selectedVersion,
	storedChoice,
	unnamedCopy,
	versionsToOffer,
	versionsInMode,
	type ChoiceStorage
} from './version-choice';

const KEY = 'ani-gui.version-choices';

/** An in-memory storage, with a peek at what was written. */
function memory(initial: Record<string, string> = {}) {
	const data = new Map(Object.entries(initial));
	const storage: ChoiceStorage = {
		getItem: (k) => data.get(k) ?? null,
		setItem: (k, v) => void data.set(k, v)
	};
	return { storage, raw: () => data.get(KEY) };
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

const ON = { aniGui: { flags: { video_sources: true } } };
const OFF = { aniGui: { flags: {} } };

/** Runs `body` with the window's launch flags saying the video sources'
 *  switch is `on`, as a launch decided it. */
function withSwitch<T>(on: boolean, body: () => T): T {
	const g = globalThis as { window?: unknown };
	const before = g.window;
	g.window = on ? ON : OFF;
	try {
		return body();
	} finally {
		if (before === undefined) delete g.window;
		else g.window = before;
	}
}

const uncensored: VersionInfo = { kind: 'uncensored', show_key: 'listing:show-uncensored-1' };
const standard: VersionInfo = { kind: 'standard', show_key: 'listing:show-2' };

describe('the remembered version of a show', () => {
	it('is nothing until one is chosen', () => {
		expect(storedChoice('42', memory().storage)).toBeUndefined();
	});

	it('is the one chosen, per Kitsu id', () => {
		const { storage } = memory();
		expect(rememberChoice('42', 'standard', storage)).toBe(true);
		expect(rememberChoice('7', 'uncensored', storage)).toBe(true);
		expect(storedChoice('42', storage)).toBe('standard');
		// Read with the switch on, where a request names every pick: with
		// it off, one names no version for the uncensored copy.
		expect(withSwitch(true, () => storedChoice('7', storage))).toBe('uncensored');
		expect(storedChoice('8', storage)).toBeUndefined();
	});

	it('is the latest choice when a show is chosen for again', () => {
		const { storage } = memory();
		rememberChoice('42', 'standard', storage);
		rememberChoice('42', 'uncensored', storage);
		expect(withSwitch(true, () => storedChoice('42', storage))).toBe('uncensored');
	});

	it('survives a reload: it lives in the storage, not in the module', () => {
		const first = memory();
		rememberChoice('42', 'standard', first.storage);
		const reloaded = memory({ [KEY]: first.raw()! });
		expect(storedChoice('42', reloaded.storage)).toBe('standard');
	});

	it('keeps one entry per show, the newest last, and at most MAX_CHOICES', () => {
		const { storage, raw } = memory();
		for (let i = 0; i < MAX_CHOICES + 5; i += 1) rememberChoice(String(i), 'standard', storage);
		rememberChoice('10', 'uncensored', storage);
		const kept = JSON.parse(raw()!) as [string, string][];
		expect(kept).toHaveLength(MAX_CHOICES);
		expect(kept.at(-1)).toEqual(['10', 'uncensored']);
		expect(kept.filter(([id]) => id === '10')).toHaveLength(1);
		// The oldest choices are the ones let go.
		expect(storedChoice('0', storage)).toBeUndefined();
		expect(storedChoice(String(MAX_CHOICES + 4), storage)).toBe('standard');
	});

	it('is not recorded for a page with no Kitsu id', () => {
		const { storage, raw } = memory();
		expect(rememberChoice('', 'standard', storage)).toBe(false);
		expect(raw()).toBeUndefined();
		expect(storedChoice('', storage)).toBeUndefined();
	});

	it('reads as nothing from corrupt or foreign contents', () => {
		expect(storedChoice('42', memory({ [KEY]: '{not json' }).storage)).toBeUndefined();
		expect(storedChoice('42', memory({ [KEY]: '{"42":"standard"}' }).storage)).toBeUndefined();
		const mixed = memory({
			[KEY]: JSON.stringify([
				['42', 'director'],
				['7', 'standard'],
				[42, 'standard'],
				'junk',
				['9']
			])
		});
		expect(storedChoice('42', mixed.storage)).toBeUndefined();
		expect(storedChoice('7', mixed.storage)).toBe('standard');
		expect(storedChoice('9', mixed.storage)).toBeUndefined();
	});

	it('drops corrupt entries on the next write rather than keeping them', () => {
		const { storage, raw } = memory({ [KEY]: JSON.stringify([['42', 'director'], 'junk']) });
		rememberChoice('7', 'standard', storage);
		expect(JSON.parse(raw()!)).toEqual([['7', 'standard']]);
	});

	it('reads as nothing, and writes report false, when the storage refuses', () => {
		expect(storedChoice('42', throwing)).toBeUndefined();
		expect(rememberChoice('42', 'standard', throwing)).toBe(false);
		expect(storedChoice('42', null)).toBeUndefined();
		expect(rememberChoice('42', 'standard', null)).toBe(false);
	});

	it('defaults to the renderer local storage', () => {
		const g = globalThis as { localStorage?: unknown };
		const saved = Object.getOwnPropertyDescriptor(g, 'localStorage');
		const { storage } = memory();
		Object.defineProperty(g, 'localStorage', { configurable: true, value: storage });
		try {
			expect(defaultStorage()).toBe(storage);
			rememberChoice('42', 'standard');
			expect(storedChoice('42')).toBe('standard');
		} finally {
			if (saved) Object.defineProperty(g, 'localStorage', saved);
			else delete g.localStorage;
		}
	});

	it('defaults to no storage when there is none, or reading it throws', () => {
		const g = globalThis as { localStorage?: unknown };
		const saved = Object.getOwnPropertyDescriptor(g, 'localStorage');
		try {
			Object.defineProperty(g, 'localStorage', { configurable: true, value: undefined });
			expect(defaultStorage()).toBeNull();
			Object.defineProperty(g, 'localStorage', {
				configurable: true,
				get() {
					throw new Error('SecurityError');
				}
			});
			expect(defaultStorage()).toBeNull();
		} finally {
			if (saved) Object.defineProperty(g, 'localStorage', saved);
			else delete g.localStorage;
		}
	});
});

describe('the versions a show offers', () => {
	it('are none when the show has one version, or the answer names none', () => {
		expect(versionsToOffer(undefined)).toEqual([]);
		expect(versionsToOffer(null)).toEqual([]);
		expect(versionsToOffer([])).toEqual([]);
		expect(versionsToOffer([uncensored])).toEqual([]);
	});

	it('are every version, the uncensored one first, when it has several', () => {
		// The provider lists the copies in no fixed order — JoJo (2012)
		// lists the plain one first, its later seasons the tagged one —
		// and the control should not flip between seasons of one show.
		expect(versionsToOffer([standard, uncensored])).toEqual([uncensored, standard]);
		expect(versionsToOffer([uncensored, standard])).toEqual([uncensored, standard]);
	});
});

describe('the versions a show offers in a mode', () => {
	it('leave out a version the answer says lacks the mode', () => {
		const dubbedPlain: VersionInfo[] = [
			{ ...standard, has_mode: true },
			{ ...uncensored, has_mode: false }
		];
		// One version carries the mode: nothing to choose between, and
		// a play finds the mode in the copy that carries it.
		expect(versionsToOffer(dubbedPlain)).toEqual([]);
	});

	it('keep a version the answer says carries the mode, or says nothing of', () => {
		const both: VersionInfo[] = [{ ...standard, has_mode: true }, { ...uncensored }];
		expect(versionsToOffer(both)).toEqual([{ ...uncensored }, { ...standard, has_mode: true }]);
	});
});

describe('the version selected for a show', () => {
	it('is none when nothing is offered', () => {
		expect(selectedVersion([], undefined)).toBeUndefined();
		expect(selectedVersion([], 'standard')).toBeUndefined();
	});

	it('is the remembered one when the show carries it', () => {
		expect(selectedVersion([uncensored, standard], 'standard')).toBe('standard');
		expect(selectedVersion([standard, uncensored], 'uncensored')).toBe('uncensored');
	});

	it('is the uncensored one when nothing is remembered, wherever it is listed', () => {
		expect(selectedVersion([standard, uncensored], undefined)).toBe('uncensored');
	});

	it('is the first listed when the show has neither the remembered kind nor an uncensored one', () => {
		const twoStandards: VersionInfo[] = [standard, { kind: 'standard', show_key: 'listing:x' }];
		expect(selectedVersion(twoStandards, 'uncensored')).toBe('standard');
	});
});

describe('the copy a request naming none plays', () => {
	it('is the uncensored one with the video sources switched off, as released', () => {
		expect(unnamedCopy(undefined)).toBe('uncensored');
		expect(unnamedCopy({})).toBe('uncensored');
		expect(unnamedCopy({ aniGui: { flags: {} } })).toBe('uncensored');
		expect(unnamedCopy({ aniGui: { flags: { video_sources: false } } })).toBe('uncensored');
	});

	it("is the copy the episode's number plays, the standard one, with them switched on", () => {
		expect(unnamedCopy({ aniGui: { flags: { video_sources: true } } })).toBe('standard');
	});
});

describe('the version selected for a show, with the video sources switched on', () => {
	it('is the standard one when nothing is remembered, wherever it is listed', () => {
		expect(selectedVersion([uncensored, standard], undefined, 'standard')).toBe('standard');
		expect(selectedVersion([standard, uncensored], undefined, 'standard')).toBe('standard');
	});

	it('is the remembered one when the show carries it', () => {
		expect(selectedVersion([uncensored, standard], 'uncensored', 'standard')).toBe('uncensored');
	});

	it('is the first listed when the show has neither the remembered kind nor a standard one', () => {
		const twoUncensored: VersionInfo[] = [
			uncensored,
			{ kind: 'uncensored', show_key: 'listing:y' }
		];
		expect(selectedVersion(twoUncensored, 'standard', 'standard')).toBe('uncensored');
	});
});

describe('applying a choice, with the video sources switched on', () => {
	it('remembers a choice of the uncensored copy and names it from then on', () => {
		// A play through the sources naming no version plays the copy the
		// episode's number plays: forgetting this choice would play the
		// other.
		const { storage } = memory();
		expect(applyChoice('42', 'uncensored', storage, ON)).toBe('uncensored');
		expect(withSwitch(true, () => storedChoice('42', storage))).toBe('uncensored');
	});

	it('remembers a choice of the standard copy too, and names it from then on', () => {
		// A play naming no Kitsu entry takes the released path, where
		// naming none plays the uncensored copy: a choice of the
		// standard one is named, so every path plays it.
		const { storage } = memory();
		applyChoice('42', 'uncensored', storage, ON);
		applyChoice('7', 'uncensored', storage, ON);
		expect(applyChoice('42', 'standard', storage, ON)).toBe('standard');
		expect(withSwitch(true, () => storedChoice('42', storage))).toBe('standard');
		expect(withSwitch(true, () => storedChoice('7', storage))).toBe('uncensored');
	});

	it("reads the switch from the window's launch flags when the caller does not name it", () => {
		const g = globalThis as { window?: unknown };
		const before = g.window;
		g.window = ON;
		try {
			const { storage } = memory();
			expect(applyChoice('42', 'uncensored', storage)).toBe('uncensored');
			expect(applyChoice('42', 'standard', storage)).toBe('standard');
			expect(selectedVersion([uncensored, standard], undefined)).toBe('standard');
		} finally {
			if (before === undefined) delete g.window;
			else g.window = before;
		}
	});
});

describe('applying a choice', () => {
	it('remembers a choice of the plain copy and names it from then on', () => {
		const { storage } = memory();
		expect(applyChoice('42', 'standard', storage)).toBe('standard');
		expect(storedChoice('42', storage)).toBe('standard');
	});

	it('names no version when the default is chosen, and keeps the choice', () => {
		// The backend plays the uncensored copy for a request naming no
		// version; naming it explicitly would warm and cache the same
		// listing a second time under another key. The choice is kept
		// all the same, for a launch with the video sources switched on,
		// where a request naming none plays another copy.
		const { storage, raw } = memory();
		applyChoice('42', 'standard', storage);
		applyChoice('7', 'standard', storage);
		expect(applyChoice('42', 'uncensored', storage)).toBeUndefined();
		expect(storedChoice('42', storage)).toBeUndefined();
		expect(storedChoice('7', storage)).toBe('standard');
		expect(JSON.parse(raw()!)).toEqual([
			['7', 'standard'],
			['42', 'uncensored']
		]);
	});

	it('names what the storage holds when it refuses the write', () => {
		// The play page reads the choice from storage; a page playing a
		// choice the storage never took would pair its play with
		// another page's eviction and stamp naming none.
		const refusing: ChoiceStorage = {
			getItem: () => JSON.stringify([['42', 'standard']]),
			setItem: () => {
				throw new Error('quota');
			}
		};
		expect(applyChoice('42', 'uncensored', refusing)).toBe('standard');
		expect(applyChoice('9', 'standard', throwing)).toBeUndefined();
		expect(applyChoice('9', 'standard', null)).toBeUndefined();
	});
});

describe('a choice carried across launches that flip the video sources switch', () => {
	it('is the last one made: Uncensored, picked again with the switch off, plays with it on', () => {
		// On: Uncensored is picked. Off: Standard, then Uncensored again.
		// On again: the page shows Uncensored and names it, as the viewer
		// last picked.
		const { storage } = memory();
		withSwitch(true, () => applyChoice('42', 'uncensored', storage));
		withSwitch(false, () => {
			expect(applyChoice('42', 'standard', storage)).toBe('standard');
			expect(applyChoice('42', 'uncensored', storage)).toBeUndefined();
		});
		withSwitch(true, () => {
			expect(storedChoice('42', storage)).toBe('uncensored');
			expect(selectedVersion([uncensored, standard], storedChoice('42', storage))).toBe(
				'uncensored'
			);
		});
	});

	it('is Uncensored with the switch on when it was picked with the switch off', () => {
		const { storage } = memory();
		withSwitch(false, () => applyChoice('42', 'uncensored', storage));
		expect(withSwitch(true, () => storedChoice('42', storage))).toBe('uncensored');
	});

	it('names no version with the switch off for Uncensored, wherever it was picked', () => {
		// With the switch off a request naming none plays the uncensored
		// copy: one naming it as well would cache the same listing under
		// a second key, so every request names none for it.
		const { storage } = memory();
		withSwitch(true, () => applyChoice('42', 'uncensored', storage));
		withSwitch(false, () => {
			expect(storedChoice('42', storage)).toBeUndefined();
			expect(selectedVersion([standard, uncensored], storedChoice('42', storage))).toBe(
				'uncensored'
			);
		});
	});

	it('names Standard either way when Standard was the last pick', () => {
		const { storage } = memory();
		withSwitch(true, () => applyChoice('42', 'uncensored', storage));
		withSwitch(false, () => applyChoice('42', 'standard', storage));
		expect(withSwitch(true, () => storedChoice('42', storage))).toBe('standard');
		expect(withSwitch(false, () => storedChoice('42', storage))).toBe('standard');
	});

	it('names the last pick with the switch on, and with it off names it unless it is Uncensored', () => {
		// Any run of picks, each made in either state of the switch.
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.boolean(), fc.constantFrom(...VERSION_KINDS)), { minLength: 1 }),
				(picks) => {
					const { storage } = memory();
					for (const [on, kind] of picks) withSwitch(on, () => applyChoice('42', kind, storage));
					const last = picks.at(-1)![1];
					expect(withSwitch(true, () => storedChoice('42', storage))).toBe(last);
					expect(withSwitch(false, () => storedChoice('42', storage))).toBe(
						last === 'uncensored' ? undefined : last
					);
				}
			)
		);
	});

	it('reads a choice an earlier version stored as it did then', () => {
		// 0.19 kept Standard, or nothing for a pick of Uncensored with the
		// switch off: each reads as it did then, in both states. (A pick
		// of Uncensored it kept in a launch with the switch on now names
		// none with the switch off, which the case above holds.)
		const kept = memory({ [KEY]: JSON.stringify([['42', 'standard']]) });
		expect(withSwitch(false, () => storedChoice('42', kept.storage))).toBe('standard');
		expect(withSwitch(true, () => storedChoice('42', kept.storage))).toBe('standard');
		const none = memory({ [KEY]: JSON.stringify([['7', 'standard']]) });
		expect(withSwitch(false, () => storedChoice('42', none.storage))).toBeUndefined();
		expect(withSwitch(true, () => storedChoice('42', none.storage))).toBeUndefined();
	});
});

describe('the versions a page holds, in the mode it shows', () => {
	const dubbedPlain: VersionInfo[] = [
		{ ...standard, has_mode: true },
		{ ...uncensored, has_mode: false }
	];

	it('are the answer as given in the mode it was asked in', () => {
		expect(versionsInMode(dubbedPlain, 'dub', 'dub')).toEqual(dubbedPlain);
	});

	it('say nothing of a mode after the page switched to another, until it answers', () => {
		expect(versionsInMode(dubbedPlain, 'dub', 'sub')).toEqual([{ ...standard }, { ...uncensored }]);
	});
});
