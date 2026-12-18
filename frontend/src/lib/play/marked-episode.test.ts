import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { markedEpisode } from './marked-episode';

// The backend keeps a play's resolution under the request's episode when
// the tag the play landed on names the same number, and under the tag
// itself otherwise (play.rs, `kept_under`). The mark reads the watch back
// by that key, so it must name the same one, written the same way.
describe('markedEpisode', () => {
	it('names the episode asked for when the session names none', () => {
		expect(markedEpisode('5', undefined, 5)).toBe('5');
	});

	it('names the episode asked for when the session plays it', () => {
		expect(markedEpisode('5', '5', 5)).toBe('5');
		// The same number, written another way, is the request's key.
		expect(markedEpisode('12.5', '12.50', 12.5)).toBe('12.5');
	});

	it('names the tag a renumbered play landed on', () => {
		expect(markedEpisode('2.5', '1.5', 1.5)).toBe('1.5');
	});

	it('names that tag as the session wrote it, not as a number reads back', () => {
		expect(markedEpisode('13', '12.50', 12.5)).toBe('12.50');
	});

	it('names a tag that is no number as the session wrote it', () => {
		expect(markedEpisode('3', 'SP1', 3)).toBe('SP1');
	});

	it('keys every play the backend keeps under its request by the request, and every other by its tag', () => {
		const episode = fc
			.tuple(fc.integer({ min: 1, max: 2000 }), fc.boolean())
			.map(([n, half]) => (half ? n + 0.5 : n));
		const padding = fc.constantFrom('', '0', '00');
		fc.assert(
			fc.property(episode, episode, padding, (asked, landed, pad) => {
				const requested = String(asked);
				const written = String(landed);
				const tag = written.includes('.') ? written + pad : written;
				const marked = markedEpisode(requested, tag, landed);
				expect(marked).toBe(asked === landed ? requested : tag);
			})
		);
	});
});
