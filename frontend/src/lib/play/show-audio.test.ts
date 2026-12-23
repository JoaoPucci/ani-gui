import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { knownShowAudio } from './show-audio';

const audio = fc.constantFrom('sub' as const, 'dub' as const);
const maybe = fc.option(audio, { nil: undefined });
const config = fc.option(
	audio.map((mode) => ({ mode })),
	{ nil: null }
);

describe('knownShowAudio', () => {
	it("takes the show's own choice, then a switch's, then the session's start, then the Settings (property)", () => {
		fc.assert(
			fc.property(maybe, maybe, maybe, config, (chosen, switched, started, cfg) => {
				const known = knownShowAudio({ chosen, switched, started, config: cfg });
				expect(known).toBe(chosen ?? switched ?? started ?? cfg?.mode);
			})
		);
	});

	it('keeps the audio the session was started in when the settings could not be read', () => {
		expect(
			knownShowAudio({ chosen: undefined, switched: undefined, started: 'dub', config: null })
		).toBe('dub');
	});

	it('keeps the audio the session was started in over Settings that say otherwise', () => {
		expect(
			knownShowAudio({
				chosen: undefined,
				switched: undefined,
				started: 'dub',
				config: { mode: 'sub' }
			})
		).toBe('dub');
	});

	it('knows nothing with nothing to go on', () => {
		expect(
			knownShowAudio({ chosen: undefined, switched: undefined, started: undefined, config: null })
		).toBeUndefined();
	});
});
