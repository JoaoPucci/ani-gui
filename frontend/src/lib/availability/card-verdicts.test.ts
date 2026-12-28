import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';

import { createCardVerdicts, verdictAttr } from './card-verdicts';

describe('card verdicts', () => {
	it('gathers each verdict as it lands, the later answer for a show winning', () => {
		const verdicts = createCardVerdicts();
		expect(get(verdicts)).toEqual({});
		verdicts.record({ a: true });
		verdicts.record({ b: false });
		verdicts.record({ a: false });
		expect(get(verdicts)).toEqual({ a: false, b: false });
	});

	it('keeps what it was told whatever audio the Settings name: no verdict depends on it', () => {
		const verdicts = createCardVerdicts();
		verdicts.record({ a: true, b: false });
		verdicts.record({ c: true });
		expect(get(verdicts)).toEqual({ a: true, b: false, c: true });
	});

	it('forgets a show asked again whose verdict is no longer known', () => {
		const verdicts = createCardVerdicts();
		verdicts.record({ a: true, b: false, c: true });
		// a and b were asked again: a is still known, b is not; c was
		// not asked and stands.
		verdicts.record({ a: false }, ['a', 'b']);
		expect(get(verdicts)).toEqual({ a: false, c: true });
	});

	it('names a card yes, no, or nothing at all', () => {
		const known = { a: true, b: false };
		expect(verdictAttr(known, 'a')).toBe('yes');
		expect(verdictAttr(known, 'b')).toBe('no');
		expect(verdictAttr(known, 'c')).toBeUndefined();
	});
});
