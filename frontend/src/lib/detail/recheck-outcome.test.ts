import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { recheckFailed, recheckStillGated, type RecheckOutcomePage } from './recheck-outcome';

/** A page that records each step, and throws from the ones named. */
function page(throwing: Set<string> = new Set()) {
	const did: string[] = [];
	const step = (name: string) => () => {
		did.push(name);
		if (throwing.has(name)) throw new Error(`${name} broke`);
	};
	const written: unknown[] = [];
	const p: RecheckOutcomePage<{ count: number }> = {
		letGo: step('letGo'),
		tellFailed: step('tellFailed'),
		tellStillGated: step('tellStillGated'),
		writeBack: (refresh) => {
			written.push(refresh);
			step('writeBack')();
		}
	};
	return { p, did, written };
}

describe('recheckFailed', () => {
	it('lets go and says the recheck failed before writing back the answer', () => {
		const { p, did, written } = page();
		recheckFailed({ count: 4 }, p);
		expect(did).toEqual(['letGo', 'tellFailed', 'writeBack']);
		expect(written).toEqual([{ count: 4 }]);
	});

	it('writes nothing back when there is no answer to write', () => {
		const { p, did } = page();
		recheckFailed(null, p);
		expect(did).toEqual(['letGo', 'tellFailed']);
	});

	it('has already let go and said so when the write-back throws', () => {
		const { p, did } = page(new Set(['writeBack']));
		expect(() => recheckFailed({ count: 4 }, p)).toThrow('writeBack broke');
		expect(did).toEqual(['letGo', 'tellFailed', 'writeBack']);
	});
});

describe('recheckStillGated', () => {
	it('writes the answer back, then lets go, then says the episode is still not listed', () => {
		const { p, did, written } = page();
		recheckStillGated({ count: 4 }, p);
		expect(did).toEqual(['writeBack', 'letGo', 'tellStillGated']);
		expect(written).toEqual([{ count: 4 }]);
	});

	it('has said nothing when the write-back throws, so the failure the gate says next is the only notice', () => {
		const { p, did } = page(new Set(['writeBack']));
		expect(() => recheckStillGated({ count: 4 }, p)).toThrow('writeBack broke');
		expect(did).toEqual(['writeBack']);
	});
});

describe('a recheck outcome, whichever step throws', () => {
	const steps = ['letGo', 'tellFailed', 'tellStillGated', 'writeBack'];

	it('a failure says so before any write-back, and a still-short count says nothing before its write-back', () => {
		fc.assert(
			fc.property(fc.subarray(steps), fc.boolean(), fc.boolean(), (broken, failed, withAnswer) => {
				const { p, did } = page(new Set(broken));
				try {
					if (failed) recheckFailed(withAnswer ? { count: 1 } : null, p);
					else recheckStillGated({ count: 1 }, p);
				} catch {
					// The gate catches what an outcome throws.
				}
				const wrote = did.indexOf('writeBack');
				if (failed) {
					if (wrote >= 0) expect(did.slice(0, wrote)).toEqual(['letGo', 'tellFailed']);
					expect(did).not.toContain('tellStillGated');
				} else {
					expect(did[0]).toBe('writeBack');
					expect(did).not.toContain('tellFailed');
				}
				// At most one notice, ever.
				expect(did.filter((d) => d.startsWith('tell')).length).toBeLessThanOrEqual(1);
			})
		);
	});
});
