import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { handoffOpen } from './handoff-open';

describe('handoffOpen', () => {
	it('takes a press with no switch on its way and no launch of its own out', () => {
		expect(handoffOpen({ switching: false, launching: false, ready: true })).toBe(true);
	});

	it('holds the entry while a switch is on its way', () => {
		expect(handoffOpen({ switching: true, launching: false, ready: true })).toBe(false);
	});

	it('holds the entry while a launch of its own is out', () => {
		expect(handoffOpen({ switching: false, launching: true, ready: true })).toBe(false);
	});

	it('holds the entry until what it hands is known', () => {
		expect(handoffOpen({ switching: false, launching: false, ready: false })).toBe(false);
	});

	it('takes a press only when nothing holds it', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (switching, launching, ready) => {
				expect(handoffOpen({ switching, launching, ready })).toBe(
					!switching && !launching && ready
				);
			})
		);
	});
});
