// What Home's overlay says when a Continue card's play failed.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import type { HistoryEntry } from '$lib/api';
import { m } from '$lib/paraglide/messages';
import { kitsuRefAnswer } from '$lib/testing/wire-answers';
import { resumeFailed, type ResumeFailureDeps, type ResumedCard } from './resume-failure';
import type { ResumePlayArgs } from './start-resume';

const MATCH = kitsuRefAnswer({ id: '7', canonical_title: 'Gintama' });
const NO_DUB = { kind: 'no_dub', sub_served: true };
const OTHER = { kind: 'episode_unavailable' };
const CARD: ResumedCard = { entry: { id: 'row-1' } as HistoryEntry, match: MATCH };

function args(over: Partial<ResumePlayArgs> = {}): ResumePlayArgs {
	return { match: MATCH, title: 'Gintama', episode: 3, mode: 'dub', ...over };
}

function failurePage(over: Partial<ResumeFailureDeps> = {}) {
	const show = vi.fn<ResumeFailureDeps['show']>();
	return {
		single: vi.fn(() => false),
		worded: vi.fn(async () => 'worded'),
		line: vi.fn((row: string) => ({ id: row, title: 'Line' })),
		stillGuessed: vi.fn(async () => true as const),
		clicked: vi.fn((): ResumedCard | null => CARD),
		sourcesOn: () => true,
		...over,
		show
	};
}

describe('resumeFailed', () => {
	it('shows the failure worded, with no pick for a card that is not a guess', async () => {
		const deps = failurePage();
		await resumeFailed('Gintama', OTHER, args(), () => true, false, deps);
		expect(deps.worded).toHaveBeenCalledWith(OTHER, args(), false);
		expect(deps.show).toHaveBeenCalledWith({
			title: 'Gintama',
			message: 'worded',
			guess: undefined
		});
	});

	it('offers the pick for a guess still standing', async () => {
		const deps = failurePage();
		await resumeFailed(
			'Gintama',
			OTHER,
			args({ guess: true, row: 'row-1' }),
			() => true,
			false,
			deps
		);
		expect(deps.show).toHaveBeenCalledWith({
			title: 'Gintama',
			message: 'worded',
			guess: { row: 'row-1', matchId: '7', title: 'Line', episode: 3 }
		});
	});

	it('offers no pick for a guess whose line could not be read', async () => {
		const deps = failurePage();
		await resumeFailed(
			'Gintama',
			OTHER,
			args({ guess: true, row: 'row-1' }),
			() => true,
			true,
			deps
		);
		expect(deps.line).not.toHaveBeenCalled();
		expect(deps.show).toHaveBeenCalledWith(expect.objectContaining({ guess: undefined }));
	});

	it("says the clicked card's episode has no dub, with the subtitles one click away", async () => {
		const deps = failurePage();
		await resumeFailed('Gintama', NO_DUB, args(), () => true, false, deps);
		expect(deps.show).toHaveBeenCalledWith({
			title: 'Gintama',
			message: m.play_dub_none_body(),
			noDub: CARD,
			single: false
		});
	});

	it('names no episode in the no-dub notice of a show of one video', async () => {
		const deps = failurePage({ single: vi.fn(() => true) });
		await resumeFailed('Gintama', NO_DUB, args(), () => true, false, deps);
		expect(deps.show).toHaveBeenCalledWith(
			expect.objectContaining({ message: null, single: true, noDub: CARD })
		);
	});

	it('words a no-dub failure as any other for another card, without the sources, or in the subtitles', async () => {
		for (const deps of [
			failurePage({ clicked: () => null }),
			failurePage({ clicked: () => ({ ...CARD, match: kitsuRefAnswer({ id: '8' }) }) }),
			failurePage({ sourcesOn: () => false })
		]) {
			await resumeFailed('Gintama', NO_DUB, args(), () => true, false, deps);
			expect(deps.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'worded' }));
		}
		const sub = failurePage();
		await resumeFailed('Gintama', NO_DUB, args({ mode: 'sub' }), () => true, false, sub);
		expect(sub.show).toHaveBeenCalledWith(expect.objectContaining({ message: 'worded' }));
	});

	it('says nothing for a click the viewer moved on from, while worded or while the pick was checked', async () => {
		const early = failurePage();
		await resumeFailed('Gintama', OTHER, args(), () => false, false, early);
		expect(early.show).not.toHaveBeenCalled();
		expect(early.stillGuessed).not.toHaveBeenCalled();

		let current = true;
		const late = failurePage({
			stillGuessed: vi.fn(async () => {
				current = false;
				return true as const;
			})
		});
		await resumeFailed(
			'Gintama',
			OTHER,
			args({ guess: true, row: 'row-1' }),
			() => current,
			false,
			late
		);
		expect(late.show).not.toHaveBeenCalled();
	});

	it("treats a click with no claim as still the viewer's", async () => {
		const deps = failurePage();
		await resumeFailed('Gintama', OTHER, args(), undefined, undefined, deps);
		expect(deps.show).toHaveBeenCalledTimes(1);
	});

	it('shows exactly one overlay for a click still current, the no-dub one only for the card clicked (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom(NO_DUB, OTHER),
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				async (error, mode, sourcesOn, sameCard, current) => {
					const deps = failurePage({
						sourcesOn: () => sourcesOn,
						clicked: () => (sameCard ? CARD : null)
					});
					await resumeFailed('T', error, args({ mode }), () => current, false, deps);
					expect(deps.show).toHaveBeenCalledTimes(current ? 1 : 0);
					if (!current) return;
					const noDub = error === NO_DUB && mode === 'dub' && sourcesOn && sameCard;
					const shown = deps.show.mock.calls[0][0];
					expect(shown.noDub !== undefined).toBe(noDub);
					expect(shown.message).toBe(noDub ? m.play_dub_none_body() : 'worded');
				}
			)
		);
	});
});
