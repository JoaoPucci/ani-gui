import { describe, expect, it } from 'vitest';
import fc from 'fast-check';

import type { Config } from '$lib/api';
import { createPageChanges } from './page-changes';

const cfg = (over: Partial<Config>) =>
	({
		mode: 'sub',
		image_cache_cap_mb: 500,
		primary_account: '',
		sources_off: [],
		...over
	}) as Config;

describe("a page's changes, sent at a write's turn", () => {
	it('go on top of the settings as stored, which keep what another page saved', () => {
		const changes = createPageChanges();
		const read = cfg({});
		const page = cfg({ sources_off: ['a'] });
		changes.mark(read, page);
		// Another page saved the primary tracker meanwhile.
		const stored = cfg({ primary_account: 'mal' });
		expect(changes.onto(stored, page)).toEqual(cfg({ primary_account: 'mal', sources_off: ['a'] }));
	});

	it('are sent as the page holds them at the turn, not as first changed', () => {
		const changes = createPageChanges();
		const read = cfg({});
		changes.mark(read, cfg({ image_cache_cap_mb: 600 }));
		const page = cfg({ image_cache_cap_mb: 750 });
		changes.mark(cfg({ image_cache_cap_mb: 600 }), page);
		expect(changes.onto(cfg({}), page).image_cache_cap_mb).toBe(750);
	});

	it("stay the page's until a write carrying them as the page holds them lands", () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ image_cache_cap_mb: 600 }));
		// Typed again while the write of 600 was out.
		const page = cfg({ image_cache_cap_mb: 750 });
		changes.mark(cfg({ image_cache_cap_mb: 600 }), page);
		changes.landed(cfg({ image_cache_cap_mb: 600 }), page);
		expect(changes.onto(cfg({ image_cache_cap_mb: 600 }), page).image_cache_cap_mb).toBe(750);
		changes.landed(cfg({ image_cache_cap_mb: 750 }), page);
		// Saved: the stored settings stand as they are.
		const stored = cfg({ image_cache_cap_mb: 9 });
		expect(changes.onto(stored, page)).toEqual(stored);
	});

	it('let go of a change put back to what is stored', () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ sources_off: ['a'] }));
		changes.drop('sources_off');
		const stored = cfg({ sources_off: ['b'] });
		expect(changes.onto(stored, cfg({ sources_off: ['a'] }))).toEqual(stored);
	});

	it('send exactly the fields the page changed, whatever else is stored', () => {
		const keys = ['mode', 'image_cache_cap_mb', 'primary_account', 'sources_off'] as const;
		const value = fc.oneof(fc.integer(), fc.string(), fc.array(fc.string(), { maxLength: 2 }));
		const settings = fc.record({
			mode: value,
			image_cache_cap_mb: value,
			primary_account: value,
			sources_off: value
		}) as fc.Arbitrary<unknown> as fc.Arbitrary<Config>;
		fc.assert(
			fc.property(settings, settings, settings, (read, page, stored) => {
				const changes = createPageChanges();
				changes.mark(read, page);
				const sent = changes.onto(stored, page) as unknown as Record<string, unknown>;
				for (const k of keys) {
					const changed = JSON.stringify(read[k]) !== JSON.stringify(page[k]);
					expect(sent[k]).toEqual(changed ? page[k] : stored[k]);
				}
			})
		);
	});
});
