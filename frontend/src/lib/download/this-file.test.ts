import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { thisFileRange } from './this-file';
import type { OfferedEpisodes } from '$lib/availability/episode-offer';

const offered = (joined: { first: number; last: number }[]): OfferedEpisodes => ({
	alsoPlayable: [],
	withheld: [],
	joined: joined.map((j) => ({ ...j, secs: 2868 }))
});
const audio = fc.constantFrom('sub' as const, 'dub' as const);
const range = fc.option(fc.constantFrom('1–2', '3–4'), { nil: null });

describe('thisFileRange', () => {
	it('is the range of the video playing while the download is in its audio', () => {
		fc.assert(
			fc.property(audio, range, fc.integer({ min: 1, max: 9 }), (mode, playing, episode) => {
				const file = offered([{ first: episode, last: episode + 3 }]);
				expect(
					thisFileRange({
						playing: { range: playing, audio: mode },
						audio: mode,
						episode,
						offered: file
					})
				).toBe(playing);
			})
		);
	});

	it("is the other audio's own file's, whatever the video playing holds", () => {
		const asked = {
			playing: { range: '1–2', audio: 'sub' as const },
			audio: 'dub' as const,
			episode: 1
		};
		expect(thisFileRange({ ...asked, offered: offered([{ first: 1, last: 3 }]) })).toBe('1–3');
		// Nothing said of its files, no file begins there, or none is joined.
		expect(thisFileRange({ ...asked, offered: null })).toBeNull();
		expect(thisFileRange({ ...asked, offered: offered([{ first: 4, last: 5 }]) })).toBeNull();
		expect(thisFileRange({ ...asked, offered: offered([]) })).toBeNull();
	});
});
