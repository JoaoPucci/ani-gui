import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { audioLabel } from './audio-label';
import { m } from '$lib/paraglide/messages';
import { locales } from '$lib/paraglide/runtime';

describe('audioLabel', () => {
	it('names the two audios apart, as the audio switch does, in every locale', () => {
		fc.assert(
			fc.property(fc.constantFrom(...locales), (locale) => {
				expect(m.app_audio_sub({}, { locale })).not.toBe(m.app_audio_dub({}, { locale }));
			})
		);
		expect([audioLabel('sub'), audioLabel('dub')]).toEqual([m.app_audio_sub(), m.app_audio_dub()]);
	});
});
