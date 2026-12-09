import { availabilitySteps } from '$lib/api';
import type { Steps, StepsAsk } from '$lib/availability/steps';

/** The most a download asks for when the count is unknown: where the
 *  backend opens one (`DOWNLOAD_FALLBACK_END`, held by the wire
 *  contract), and the bound of its inputs. */
export const RANGE_FALLBACK_CAP = 10;

/**
 * The From/To a download's Range mode opens on, as the backend answers
 * it for `maxEpisode`, how far a download may go (`POST
 * /api/availability/steps`, its `download`): the whole season when the
 * count is known, else 1 to the fallback end. Range exists for
 * multi-episode picks, so it never opens on the clicked episode alone
 * (13..13 on the last episode of a 13-episode show). `null` when the
 * backend could not be asked: the inputs keep what they hold.
 */
export async function rangeOnEnter(
	maxEpisode: number | null,
	ask: (asks: StepsAsk[]) => Promise<Steps[]> = availabilitySteps
): Promise<{ start: number; end: number } | null> {
	try {
		const [steps] = await ask([{ download_max: maxEpisode }]);
		if (!steps) return null;
		return { start: steps.download.from, end: steps.download.to };
	} catch {
		return null;
	}
}

/** The renderer's own rule, still in use until the pages read the backend's. */
export function defaultRangeOnEnter(
	maxEpisode: number | null,
	rangeFallbackCap: number
): { start: number; end: number } {
	const end = maxEpisode ?? rangeFallbackCap;
	return { start: 1, end: Math.max(1, end) };
}
