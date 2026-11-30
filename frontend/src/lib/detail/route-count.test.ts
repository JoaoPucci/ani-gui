import { describe, expect, it } from 'vitest';

import type { AiringStatus } from '$lib/api';
import { routeCount } from './episode-caps';

const airing = (aired: number | null, onAir: boolean) =>
	({
		aired,
		next_episode: onAir && aired !== null ? aired + 1 : null,
		next_airing_at: onAir ? 4_102_444_800 : null,
		upcoming: []
	}) as AiringStatus;

describe('routeCount', () => {
	it("holds a show on air to the episodes aired, and to Kitsu's count", () => {
		expect(routeCount(12, airing(5, true))).toBe(5);
		expect(routeCount(12, airing(14, true))).toBe(12);
		expect(routeCount(null, airing(5, true))).toBe(5);
	});

	it("takes Kitsu's count for any other show, AniList's only where Kitsu has none", () => {
		// AniList can file a long show in parts: Ranma ½'s entry there
		// has 18 of Kitsu's 161.
		expect(routeCount(161, airing(18, false))).toBe(161);
		expect(routeCount(null, airing(18, false))).toBe(18);
	});

	it('is unknown when neither is known', () => {
		expect(routeCount(null, null)).toBeNull();
		expect(routeCount(null, airing(null, false))).toBeNull();
		expect(routeCount(24, null)).toBe(24);
	});

	it('reads a Kitsu count of 0 as unknown, and lists nothing to a count of 0', () => {
		expect(routeCount(0, airing(18, false))).toBe(18);
		expect(routeCount(0, airing(18, true))).toBe(18);
		expect(routeCount(0, null)).toBeNull();
		expect(routeCount(null, airing(0, false))).toBeNull();
	});
});
