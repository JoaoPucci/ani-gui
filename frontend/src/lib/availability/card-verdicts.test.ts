import { describe, expect, it } from 'vitest';
import { get } from 'svelte/store';

import { createCardVerdicts, verdictAttr } from './card-verdicts';

describe('card verdicts', () => {
	it('gathers each verdict as it lands, the later answer for a show winning', () => {
		const verdicts = createCardVerdicts();
		expect(get(verdicts)).toEqual({});
		verdicts.record('sub', { a: true });
		verdicts.record('sub', { b: false });
		verdicts.record('sub', { a: false });
		expect(get(verdicts)).toEqual({ a: false, b: false });
	});

	it('forgets what was answered for the other audio', () => {
		const verdicts = createCardVerdicts();
		verdicts.record('sub', { a: true, b: false });
		verdicts.record('dub', { c: true });
		expect(get(verdicts)).toEqual({ c: true });
	});

	it('names a card yes, no, or nothing at all', () => {
		const known = { a: true, b: false };
		expect(verdictAttr(known, 'a')).toBe('yes');
		expect(verdictAttr(known, 'b')).toBe('no');
		expect(verdictAttr(known, 'c')).toBeUndefined();
	});
});
