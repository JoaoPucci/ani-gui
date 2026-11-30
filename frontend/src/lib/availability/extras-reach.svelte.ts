/**
 * Whether a show's extras can play at all right now, as the backend
 * answers `GET /api/extras`: they play only through hianime, and while
 * hianime is down they cannot. Read once when Home, the detail page or
 * the player opens; a failed read leaves the last answer, which starts as "they
 * can". The entry points that start a play from history read it
 * ($lib/play/extra-fallback).
 */

import { extrasReach, type ExtrasView } from '$lib/api';

let hidden = $state(false);

/** Whether extras are hidden: the last answer said they cannot play. */
export function extrasHidden(): boolean {
	return hidden;
}

/** Ask the backend again. */
export async function readExtrasReach(
	read: () => Promise<ExtrasView> = () => extrasReach()
): Promise<void> {
	try {
		hidden = (await read()).unreachable === true;
	} catch {
		// Unanswered: the last answer stands.
	}
}
