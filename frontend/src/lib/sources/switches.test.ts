import { describe, expect, it } from 'vitest';

import type { SourceRow } from '$lib/api';
import { cancelsClick } from './switches';

const row = (id: string, on: boolean) => ({ id, on }) as SourceRow;

describe("a click on a source's switch", () => {
	it('stands when the press moved the switch, so Chromium does not put the box back', () => {
		expect(cancelsClick([row('a', false)], 'a', false)).toBe(false);
		expect(cancelsClick([row('a', true)], 'a', true)).toBe(false);
	});

	it('is cancelled when the press did not move it: it waits, or it is refused', () => {
		expect(cancelsClick([row('a', true)], 'a', false)).toBe(true);
		expect(cancelsClick([row('a', false)], 'a', true)).toBe(true);
	});

	it('is cancelled for a switch the rows no longer have', () => {
		expect(cancelsClick([row('a', true)], 'gone', true)).toBe(true);
	});
});
