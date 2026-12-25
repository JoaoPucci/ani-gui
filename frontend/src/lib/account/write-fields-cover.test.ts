// Whether a newer save that landed leaves nothing of an older save that
// could not be saved missing: what takes the older one's "Couldn't
// save…" notice down (`unsaved-notices.ts`). The fields go by
// `keepWrite`, the rule that would have superseded the older save had it
// still been held; the episode must not be lower, as the backend never
// lowers a tracker's count on a progress write.

import { describe, expect, it } from 'vitest';

import { coversUnsaved } from './write-fields';

const episode = (progress: number) => ({ sent: { progress }, declared: ['progress'] as const });

describe('a progress save that could not be saved', () => {
	it('is covered by a newer save of the same or a later episode', () => {
		expect(coversUnsaved(episode(5), { progress: 6 })).toBe(true);
		expect(coversUnsaved(episode(5), { progress: 5 })).toBe(true);
		expect(coversUnsaved(episode(5), { progress: 9, status: 'current' })).toBe(true);
	});

	it('is not covered by a newer save of an earlier episode', () => {
		expect(coversUnsaved(episode(5), { progress: 4 })).toBe(false);
	});

	it('is not covered by a newer save that sets no episode', () => {
		expect(coversUnsaved(episode(5), { status: 'paused' })).toBe(false);
		expect(coversUnsaved(episode(5), {})).toBe(false);
	});

	it('is not covered when either save never said what it sent', () => {
		expect(coversUnsaved(episode(5), null)).toBe(false);
		expect(coversUnsaved({ sent: null, declared: ['progress'] }, { progress: 9 })).toBe(false);
	});

	it('counts a status it set without declaring for nothing: the episode decides', () => {
		const created = { sent: { status: 'current', progress: 1 }, declared: ['progress'] as const };
		expect(coversUnsaved(created, { progress: 2 })).toBe(true);
	});
});

describe('a finale that could not be saved', () => {
	const finale = {
		sent: { status: 'completed', progress: 12 },
		declared: ['status', 'progress'] as const
	};

	it('is covered by a newer save of its episode or later, with or without the completion', () => {
		// A completion never goes without its episode (`keepWrite`): once
		// the episode is covered, the completion is no longer the older
		// save's to send.
		expect(coversUnsaved(finale, { progress: 12 })).toBe(true);
		expect(coversUnsaved(finale, { status: 'completed', progress: 12 })).toBe(true);
	});

	it('is not covered by a newer save that sets only a status', () => {
		expect(coversUnsaved(finale, { status: 'dropped' })).toBe(false);
	});

	it('is not covered by a newer save of an earlier episode', () => {
		expect(coversUnsaved(finale, { progress: 11 })).toBe(false);
	});
});
