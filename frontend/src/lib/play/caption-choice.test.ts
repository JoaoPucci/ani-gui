// @vitest-environment happy-dom
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
	captionChoiceOf,
	defaultStorage,
	MAX_CAPTION_CHOICES,
	rememberCaption,
	storedCaption,
	type CaptionChoiceStorage
} from './caption-choice';

function memory(): CaptionChoiceStorage & { data: Map<string, string> } {
	const data = new Map<string, string>();
	return {
		data,
		getItem: (k) => data.get(k) ?? null,
		setItem: (k, v) => void data.set(k, v)
	};
}

describe('the remembered captions choice', () => {
	it('is kept per show', () => {
		const s = memory();
		expect(rememberCaption('42', 'sub', 'es-419', s)).toBe(true);
		expect(rememberCaption('7', 'sub', 'off', s)).toBe(true);
		expect(storedCaption('42', 'sub', s)).toBe('es-419');
		expect(storedCaption('7', 'sub', s)).toBe('off');
		expect(storedCaption('99', 'sub', s)).toBeUndefined();
	});

	it('is replaced by the next choice on the same show', () => {
		const s = memory();
		rememberCaption('42', 'sub', 'es-419', s);
		rememberCaption('42', 'sub', 'off', s);
		expect(storedCaption('42', 'sub', s)).toBe('off');
	});

	it('keeps the most recent shows when there are too many', () => {
		const s = memory();
		for (let i = 0; i <= MAX_CAPTION_CHOICES; i++) rememberCaption(String(i), 'sub', 'en', s);
		expect(storedCaption('0', 'sub', s)).toBeUndefined();
		expect(storedCaption(String(MAX_CAPTION_CHOICES), 'sub', s)).toBe('en');
	});

	it('reads a corrupt or refused storage as no choice, and remembers nothing without a show', () => {
		const corrupt = memory();
		corrupt.data.set('ani-gui.caption-choices', '{not json');
		expect(storedCaption('42', 'sub', corrupt)).toBeUndefined();
		const refusing: CaptionChoiceStorage = {
			getItem: () => null,
			setItem: () => {
				throw new Error('quota');
			}
		};
		expect(rememberCaption('42', 'sub', 'en', refusing)).toBe(false);
		expect(rememberCaption('', 'sub', 'en', memory())).toBe(false);
		expect(rememberCaption('42', 'sub', 'en', null)).toBe(false);
	});

	it('round-trips any show and choice, leaving the other shows as they were', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						fc.stringMatching(/^[0-9]{1,6}$/),
						fc.constantFrom('off', 'en', 'pt-BR', 'es-419', 'zh-Hant')
					),
					{
						maxLength: 30
					}
				),
				(writes) => {
					const s = memory();
					const last = new Map<string, string>();
					for (const [id, choice] of writes) {
						rememberCaption(id, 'sub', choice, s);
						last.set(id, choice);
					}
					for (const [id, choice] of last) expect(storedCaption(id, 'sub', s)).toBe(choice);
				}
			)
		);
	});
});

// A play in dub starts with captions off unless the viewer turned them
// on in a dub play of the show; a play in sub keeps the show's choice.
// A choice remembered before plays recorded their audio was kept with
// no audio, and goes on applying to sub plays alone.
describe('the remembered captions choice, per audio', () => {
	const audios = fc.constantFrom<'sub' | 'dub'>('sub', 'dub');
	const choices = fc.constantFrom('off', 'en', 'pt-BR', 'es-419', 'zh-Hant');
	const shows = fc.stringMatching(/^[0-9]{1,3}$/);

	it('reads Off for a dub play of a show never picked on in dub, whatever its sub plays picked', () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(shows, choices), { maxLength: 20 }),
				shows,
				(subPicks, show) => {
					const s = memory();
					for (const [id, choice] of subPicks) rememberCaption(id, 'sub', choice, s);
					expect(storedCaption(show, 'dub', s)).toBe('off');
				}
			)
		);
	});

	it('reads, for each audio, the last choice picked in a play in that audio', () => {
		fc.assert(
			fc.property(fc.array(fc.tuple(shows, audios, choices), { maxLength: 30 }), (picks) => {
				const s = memory();
				const last = new Map<string, string>();
				for (const [id, audio, choice] of picks) {
					expect(rememberCaption(id, audio, choice, s)).toBe(true);
					last.set(`${audio}:${id}`, choice);
				}
				for (const [id] of picks) {
					expect(storedCaption(id, 'sub', s)).toBe(last.get(`sub:${id}`));
					expect(storedCaption(id, 'dub', s)).toBe(last.get(`dub:${id}`) ?? 'off');
				}
			})
		);
	});

	it('applies a choice kept before plays recorded their audio to sub plays alone', () => {
		fc.assert(
			fc.property(fc.array(fc.tuple(shows, choices), { maxLength: 20 }), (kept) => {
				const s = memory();
				// As an earlier release left it: one entry per show, no audio.
				s.data.set('ani-gui.caption-choices', JSON.stringify(kept));
				for (const [id] of kept) {
					const first = kept.find(([k]) => k === id)?.[1];
					expect(storedCaption(id, 'sub', s)).toBe(first);
					expect(storedCaption(id, 'dub', s)).toBe('off');
				}
			})
		);
	});

	it('keeps every choice kept before plays recorded their audio when a dub play picks', () => {
		const s = memory();
		const kept = JSON.stringify([
			['42', 'es-419'],
			['7', 'off']
		]);
		s.data.set('ani-gui.caption-choices', kept);
		rememberCaption('42', 'dub', 'en', s);
		expect(s.data.get('ani-gui.caption-choices')).toBe(kept);
		expect(storedCaption('42', 'sub', s)).toBe('es-419');
		expect(storedCaption('42', 'dub', s)).toBe('en');
	});

	it('keeps the most recent shows picked on in dub when there are too many', () => {
		const s = memory();
		for (let i = 0; i <= MAX_CAPTION_CHOICES; i++) rememberCaption(String(i), 'dub', 'en', s);
		expect(storedCaption('0', 'dub', s)).toBe('off');
		expect(storedCaption(String(MAX_CAPTION_CHOICES), 'dub', s)).toBe('en');
	});

	it('reads a corrupt dub store as no dub choice: Off', () => {
		const s = memory();
		rememberCaption('42', 'dub', 'en', s);
		for (const [k] of s.data) if (k !== 'ani-gui.caption-choices') s.data.set(k, '{not json');
		expect(storedCaption('42', 'dub', s)).toBe('off');
	});
});

describe('captionChoiceOf', () => {
	const list = [
		{ kind: 'metadata', language: '' },
		{ kind: 'subtitles', language: 'pt-BR' },
		{ kind: 'captions', language: 'es-419' },
		{ kind: 'subtitles', language: 'und' },
		{ kind: 'subtitles', language: '' }
	];

	it('remembers off, and a picked track by its language tag', () => {
		expect(captionChoiceOf(list, 'off')).toBe('off');
		expect(captionChoiceOf(list, 1)).toBe('pt-BR');
		expect(captionChoiceOf(list, 2)).toBe('es-419');
	});

	it('remembers nothing for a track of no known language, a non-caption track, or no track', () => {
		expect(captionChoiceOf(list, 3)).toBeUndefined();
		expect(captionChoiceOf(list, 4)).toBeUndefined();
		expect(captionChoiceOf(list, 0)).toBeUndefined();
		expect(captionChoiceOf(list, 9)).toBeUndefined();
	});
});

describe('the default store', () => {
	it("is the renderer's local storage, and none where reading it throws", () => {
		expect(defaultStorage()).toBe(globalThis.localStorage);
		const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			get() {
				throw new Error('denied');
			}
		});
		try {
			expect(defaultStorage()).toBeNull();
			expect(storedCaption('42', 'sub')).toBeUndefined();
		} finally {
			if (descriptor) Object.defineProperty(globalThis, 'localStorage', descriptor);
		}
	});
});
