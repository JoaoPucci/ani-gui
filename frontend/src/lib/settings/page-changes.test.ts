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

describe("a page's changes whose write failed", () => {
	it("stay the page's while it is open, so its next write carries them", () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		changes.failed(changes.stamp());
		expect(changes.onto(cfg({}), cfg({ mode: 'dub' })).mode).toBe('dub');
	});

	it("are the page's no longer once it closes: a write it left keeps what another page saved since", () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		changes.failed(changes.stamp());
		// A switch pressed before the page closed is still to go.
		const page = cfg({ mode: 'dub', sources_off: ['a'] });
		changes.mark(cfg({ mode: 'dub' }), page);
		changes.close();
		// Another page saved the mode as sub meanwhile.
		expect(changes.onto(cfg({ mode: 'sub' }), page)).toEqual(
			cfg({ mode: 'sub', sources_off: ['a'] })
		);
	});

	it('made after the failed write was built are not taken with it', () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		const at = changes.stamp();
		// Typed while that write was out, for the next to carry.
		const page = cfg({ mode: 'dub', image_cache_cap_mb: 750 });
		changes.mark(cfg({ mode: 'dub' }), page);
		changes.failed(at);
		changes.close();
		expect(changes.onto(cfg({}), page)).toEqual(cfg({ image_cache_cap_mb: 750 }));
	});

	it("made again after the failure are the page's, closed or not", () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		changes.failed(changes.stamp());
		changes.mark(cfg({ mode: 'dub' }), cfg({ mode: 'sub' }));
		changes.close();
		expect(changes.onto(cfg({ mode: 'dub' }), cfg({ mode: 'sub' })).mode).toBe('sub');
	});

	it('fail on a closed page are dropped at once', () => {
		const changes = createPageChanges();
		changes.close();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		changes.failed(changes.stamp());
		expect(changes.onto(cfg({ mode: 'sub' }), cfg({ mode: 'dub' })).mode).toBe('sub');
	});
});

describe("whether a setting is still one of a page's changes", () => {
	it('is so from its change until a write carrying it lands', () => {
		const changes = createPageChanges();
		expect(changes.has('mode')).toBe(false);
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		expect(changes.has('mode')).toBe(true);
		changes.landed(cfg({ mode: 'dub' }), cfg({ mode: 'dub' }));
		expect(changes.has('mode')).toBe(false);
	});

	it('is not, once dropped', () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		changes.drop('mode');
		expect(changes.has('mode')).toBe(false);
	});
});

describe('a change a landed write saved', () => {
	it('is saved since its own stamp, and not since a later change', () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub' }));
		const at = changes.stampOf('mode');
		expect(changes.savedSince('mode', at)).toBe(false);
		changes.landed(cfg({ mode: 'dub' }), cfg({ mode: 'dub' }));
		expect(changes.savedSince('mode', at)).toBe(true);
		changes.mark(cfg({ mode: 'dub' }), cfg({ mode: 'sub' }));
		expect(changes.savedSince('mode', changes.stampOf('mode'))).toBe(false);
	});

	it('is not one that was dropped, or went with a closed page', () => {
		const changes = createPageChanges();
		changes.mark(cfg({}), cfg({ mode: 'dub', image_cache_cap_mb: 750 }));
		const mode = changes.stampOf('mode');
		const cap = changes.stampOf('image_cache_cap_mb');
		changes.drop('mode');
		changes.failed(changes.stamp());
		changes.close();
		expect(changes.savedSince('mode', mode)).toBe(false);
		expect(changes.savedSince('image_cache_cap_mb', cap)).toBe(false);
	});
});
