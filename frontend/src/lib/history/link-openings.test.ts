// The openings of a link session's picker: the latest stands, on the
// offer it was made on.

import { describe, expect, it } from 'vitest';
import type { KitsuAnimeRef } from '$lib/api';
import type { LinkOffer } from './link-offer';
import { Openings } from './link-openings';

const offer = (id: string): LinkOffer => ({
	entry: { id: `listing:${id}`, title: id, ep_no: '1' },
	current: { id, canonical_title: id } as KitsuAnimeRef
});

describe('Openings', () => {
	it('stands for the latest opening, on the offer it was made on', () => {
		const openings = new Openings();
		const a = offer('a');
		const first = openings.next();
		expect(openings.stands(first, a, a)).toBe(true);
		expect(openings.stands(first, a, null)).toBe(false);
		expect(openings.stands(first, a, offer('b'))).toBe(false);
		const second = openings.next();
		expect(openings.stands(first, a, a)).toBe(false);
		expect(openings.stands(second, a, a)).toBe(true);
	});
});
