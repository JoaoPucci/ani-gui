import { askSteps, type StepsReader } from '$lib/availability/steps-ask';

/** The most a download asks for when the count is unknown: where the
 *  backend opens one (`DOWNLOAD_FALLBACK_END`, held by the wire
 *  contract), and the bound of its inputs. */
export const RANGE_FALLBACK_CAP = 10;

/** The From/To a download's Range mode opens on, from what the dialog
 *  knows of how far a download may go, without asking: the whole season
 *  when the count is known, else 1 to the fallback end. It is what the
 *  backend answers ({@link rangeOnEnter}), written when the backend could
 *  not be asked, so the inputs never stay on the clicked episode alone. */
export function knownRange(maxEpisode: number | null): { start: number; end: number } {
	return { start: 1, end: Math.max(1, maxEpisode ?? RANGE_FALLBACK_CAP) };
}

/**
 * The From/To a download's Range mode opens on, as the backend answers
 * it for `maxEpisode`, how far a download may go (`POST
 * /api/availability/steps`, its `download`): the whole season when the
 * count is known, else 1 to the fallback end. Range exists for
 * multi-episode picks, so it never opens on the clicked episode alone
 * (13..13 on the last episode of a 13-episode show). `null` when the
 * backend could not be asked, or `signal` was aborted before it
 * answered: the dialog then writes {@link knownRange} for an ask that
 * failed, and nothing for one aborted ($lib/download/range-seed).
 */
export async function rangeOnEnter(
	maxEpisode: number | null,
	ask: StepsReader = askSteps,
	signal?: AbortSignal
): Promise<{ start: number; end: number } | null> {
	const question = [{ download_max: maxEpisode }];
	try {
		const [steps] = await (signal ? ask(question, { signal }) : ask(question));
		if (!steps) return null;
		return { start: steps.download.from, end: steps.download.to };
	} catch {
		return null;
	}
}
