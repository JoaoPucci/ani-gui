import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { ownAudioOf } from './resume-asks';

const audio = fc.constantFrom<'sub' | 'dub'>('sub', 'dub');

describe('ownAudioOf', () => {
	it("is the show's own audio, and nothing for a show that follows the default (property)", () => {
		fc.assert(
			fc.property(fc.option(audio, { nil: undefined }), (own) => {
				expect(ownAudioOf((_id, fallback) => own ?? fallback, 'k1')).toBe(own);
			})
		);
	});

	it('is nothing when no show audio can be asked', () => {
		expect(ownAudioOf(undefined, 'k1')).toBeUndefined();
	});
});
