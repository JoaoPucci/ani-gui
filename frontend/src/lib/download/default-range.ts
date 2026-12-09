import type { Steps, StepsAsk } from '$lib/availability/steps';

/** The most a download asks for when the count is unknown. */
export const RANGE_FALLBACK_CAP = 10;

/** Not yet. */
export async function rangeOnEnter(
	maxEpisode: number | null,
	ask: (asks: StepsAsk[]) => Promise<Steps[]>
): Promise<{ start: number; end: number } | null> {
	void maxEpisode;
	void ask;
	return Promise.resolve(null);
}

/** The renderer's own rule, still in use until the pages read the backend's. */
export function defaultRangeOnEnter(
	maxEpisode: number | null,
	rangeFallbackCap: number
): { start: number; end: number } {
	const end = maxEpisode ?? rangeFallbackCap;
	return { start: 1, end: Math.max(1, end) };
}
