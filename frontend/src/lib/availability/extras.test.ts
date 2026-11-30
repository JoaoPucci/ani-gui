import { describe, expect, it } from 'vitest';

import { shownExtras } from './extras';

describe('shownExtras', () => {
	it('shows the extras an answer carries', () => {
		expect(shownExtras({ extra_episodes: ['12.5', '24.5'] })).toEqual(['12.5', '24.5']);
		expect(shownExtras({ extra_episodes: ['12.5'], extras_unreachable: false })).toEqual(['12.5']);
	});

	it('shows none while the source that plays them refuses', () => {
		expect(shownExtras({ extra_episodes: ['12.5'], extras_unreachable: true })).toEqual([]);
	});

	it('reads an answer with no extras as none', () => {
		expect(shownExtras({ extra_episodes: [] })).toEqual([]);
		expect(shownExtras({ extra_episodes: undefined as unknown as string[] })).toEqual([]);
	});
});
