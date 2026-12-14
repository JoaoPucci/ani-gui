import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { episodesStatus } from './episodes-status';

describe("the episode grid's status region", () => {
	it('says the read failed once it has', () => {
		expect(episodesStatus({ loading: false, failed: true })).toBe('failed');
	});

	it('says nothing while a read is out, a retry of a failed one included', () => {
		// Emptied while the retry is out, the region says the failure
		// again when the retry fails too: a screen reader hears each
		// attempt fail, though the note on screen reads the same.
		expect(episodesStatus({ loading: true, failed: true })).toBeNull();
		expect(episodesStatus({ loading: true, failed: false })).toBeNull();
	});

	it('says nothing once the episodes are in', () => {
		expect(episodesStatus({ loading: false, failed: false })).toBeNull();
	});
});

describe("the episode grid's status region (properties)", () => {
	it("says 'failed' iff the last read failed and none is out", () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), (loading, failed) => {
				const said = episodesStatus({ loading, failed });
				return (said === 'failed') === (failed && !loading);
			})
		);
	});

	// The announcement itself: a polite region announces what it comes
	// to say. Driven through any run of attempts, each settling failed
	// or answered, the region comes to say 'failed' once for every
	// attempt that failed, the same failure repeated included.
	it('comes to say the failure once for every attempt that fails', () => {
		fc.assert(
			fc.property(fc.array(fc.boolean(), { maxLength: 12 }), (outcomes) => {
				let failed = false;
				let said = episodesStatus({ loading: false, failed });
				let announced = 0;
				const step = (loading: boolean) => {
					const next = episodesStatus({ loading, failed });
					if (next === 'failed' && said !== 'failed') announced += 1;
					said = next;
				};
				for (const fails of outcomes) {
					step(true);
					failed = fails;
					step(false);
				}
				return announced === outcomes.filter(Boolean).length;
			})
		);
	});
});
