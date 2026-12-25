import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { failedSwitchShows, subtitlesFollow, type SwitchAsked } from './no-dub';

const noDub = { kind: 'no_dub', sub_served: true };
const other = { kind: 'episode_unavailable' };
const on = (over: Partial<SwitchAsked> = {}): SwitchAsked => ({
	mode: 'dub',
	sourcesOn: true,
	...over
});

describe('an episode with no dub', () => {
	it('plays with subtitles at once on auto-play, the failure unsaid', () => {
		expect(subtitlesFollow(noDub, on({ automatic: true }))).toBe(true);
		expect(failedSwitchShows(noDub, on({ automatic: true }))).toBe('nothing');
	});

	it('is told to a viewer who stepped onto it, with the subtitles one click away', () => {
		expect(subtitlesFollow(noDub, on())).toBe(false);
		expect(failedSwitchShows(noDub, on())).toBe('no-dub');
	});

	it('is left to "Look for the dub", which reads it itself', () => {
		expect(subtitlesFollow(noDub, on({ quiet: true, automatic: true }))).toBe(false);
		expect(failedSwitchShows(noDub, on({ quiet: true }))).toBe('nothing');
		expect(failedSwitchShows(other, on({ quiet: true }))).toBe('nothing');
	});

	it('is any failure with the switch off, or for a sub play', () => {
		expect(failedSwitchShows(noDub, on({ sourcesOn: false, automatic: true }))).toBe('failure');
		expect(subtitlesFollow(noDub, on({ sourcesOn: false, automatic: true }))).toBe(false);
		expect(failedSwitchShows(noDub, on({ mode: 'sub' }))).toBe('failure');
	});

	it('leaves every other failure to the failure overlay', () => {
		expect(failedSwitchShows(other, on())).toBe('failure');
		expect(failedSwitchShows(other, on({ automatic: true }))).toBe('failure');
		expect(subtitlesFollow(other, on({ automatic: true }))).toBe(false);
	});

	it('never both follows with subtitles and shows something', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.constantFrom<'sub' | 'dub'>('sub', 'dub'),
				fc.boolean(),
				fc.constantFrom<unknown>(noDub, other, null, new Error('x')),
				(automatic, quiet, mode, sourcesOn, error) => {
					const asked = { automatic, quiet, mode, sourcesOn };
					if (subtitlesFollow(error, asked))
						expect(failedSwitchShows(error, asked)).toBe('nothing');
					if (!sourcesOn && !quiet) expect(failedSwitchShows(error, asked)).toBe('failure');
				}
			)
		);
	});
});
