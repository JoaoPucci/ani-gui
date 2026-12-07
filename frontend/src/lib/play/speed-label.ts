/**
 * A playback rate as the player's Speed list writes it, in the
 * reader's language: `0.75` in English and Latin American Spanish,
 * `0,75` in Portuguese and Russian. No more decimals than the rate
 * has, and none for a whole one. The `×` after it is the message's.
 */

import { getLocale } from '$lib/paraglide/runtime';

export function speedRate(rate: number, locale: string = getLocale()): string {
	return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(rate);
}
