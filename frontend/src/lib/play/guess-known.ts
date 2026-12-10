/**
 * What is known now of a guessed card's guess, asked once the read the
 * player followed ended, landed or not, and before a late record still
 * due is made — split from $lib/play/guess-hold.ts for the per-file
 * complexity bar.
 */

import type { GuessSettle, GuessSettleAsk } from '$lib/api';

/** Whether what is known now settles the guess the session `as`
 *  plays, asked through `query` (`guessSettleNow`): false for a
 *  session that names no card row or show, or when the ask fails. */
export async function knownNow(
	as: { guessRow?: string; guessId?: string; shownId?: string },
	query: (ask: GuessSettleAsk) => Promise<GuessSettle>
): Promise<boolean> {
	const kitsuId = as.shownId ?? as.guessId;
	if (as.guessRow === undefined || kitsuId === undefined) return false;
	try {
		return (await query({ guess_row: as.guessRow, kitsu_id: kitsuId })).state === 'settled';
	} catch {
		return false;
	}
}
