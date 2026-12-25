import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { asksForOther, noneHere } from './none-here';
import { m } from '$lib/paraglide/messages';

const mode = fc.constantFrom('sub' as const, 'dub' as const);
const other = fc.constantFrom(null, true, false);

describe('noneHere', () => {
	it('says nothing until the sources are in and none has the show', () => {
		fc.assert(
			fc.property(mode, other, fc.boolean(), (md, otherAudio, showThisEpisode) => {
				expect(noneHere({ none: false, mode: md, otherAudio, showThisEpisode })).toBeNull();
			})
		);
	});

	it('names the audio the title does have, where that is known', () => {
		for (const showThisEpisode of [true, false]) {
			const known = { none: true, otherAudio: true, showThisEpisode };
			expect(noneHere({ ...known, mode: 'dub' })).toBe(m.play_error_stream_unavailable_in_dub());
			expect(noneHere({ ...known, mode: 'sub' })).toBe(m.play_error_stream_unavailable_in_sub());
		}
	});

	it('says the title cannot be downloaded only where the dialog offers no episode of it', () => {
		fc.assert(
			fc.property(mode, fc.constantFrom(null, false), (md, otherAudio) => {
				const unknown = { none: true, mode: md, otherAudio };
				expect(noneHere({ ...unknown, showThisEpisode: false })).toBe(
					m.detail_unavailable_message()
				);
				expect(noneHere({ ...unknown, showThisEpisode: true })).toBe(
					m.download_disabled_all_tooltip()
				);
			})
		);
	});
});

describe('asksForOther', () => {
	const asked = { none: true, open: true, onScreen: false, music: false, refused: false };

	it('asks for an open dialog with nothing in this audio', () => {
		expect(asksForOther(asked)).toBe(true);
	});

	it('asks in no other state', () => {
		const flags = fc.record({
			none: fc.boolean(),
			open: fc.boolean(),
			onScreen: fc.boolean(),
			music: fc.boolean(),
			refused: fc.boolean()
		});
		fc.assert(
			fc.property(flags, (f) => {
				const all = f.none && f.open && !f.onScreen && !f.music && !f.refused;
				expect(asksForOther(f)).toBe(all);
			})
		);
	});
});
