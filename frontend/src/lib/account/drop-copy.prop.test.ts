import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import { retryingText, unsavedText } from './drop-copy';
import { m } from '$lib/paraglide/messages';

const provider = fc.constantFrom('anilist' as const, 'mal' as const);
const title = fc.string({ minLength: 1 });
const episode = fc.integer({ min: 1, max: 5000 });

describe('the dropped-save notice, by property', () => {
	it('names the show and the episode of a series, both while retrying and once given up', () => {
		fc.assert(
			fc.property(provider, title, episode, (p, t, ep) => {
				for (const text of [
					retryingText(p, { title: t, single: false }, ep),
					unsavedText(p, { title: t, single: false }, ep)
				]) {
					expect(text).toContain(t);
					expect(text).toContain(String(ep));
				}
			})
		);
	});

	it('names a single video by its title, whatever episode the play recorded', () => {
		fc.assert(
			fc.property(provider, title, episode, episode, (p, t, a, b) => {
				const film = { title: t, single: true };
				expect(retryingText(p, film, a)).toBe(retryingText(p, film, b));
				expect(unsavedText(p, film, a)).toBe(unsavedText(p, film, b));
				expect(retryingText(p, film, a)).toContain(t);
			})
		);
	});

	it('names the tracker the save was for, and says two different things', () => {
		fc.assert(
			fc.property(provider, title, episode, fc.boolean(), (p, t, ep, single) => {
				const name = p === 'anilist' ? m.account_provider_anilist() : m.account_provider_mal();
				const show = { title: t, single };
				expect(retryingText(p, show, ep)).toContain(name);
				expect(unsavedText(p, show, ep)).toContain(name);
				expect(retryingText(p, show, ep)).not.toBe(unsavedText(p, show, ep));
			})
		);
	});
});
