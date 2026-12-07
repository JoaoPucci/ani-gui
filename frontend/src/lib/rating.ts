/**
 * A show's rating as its page and its search card write it: Kitsu's
 * average, a percentage, out of ten with one decimal, in the reader's
 * language. `8.4` in English and Latin American Spanish, `8,4` in
 * Portuguese and Russian. Null for a show with no rating.
 */

import { getLocale } from '$lib/paraglide/runtime';

export function ratingLabel(
	averageRating: number | null,
	locale: string = getLocale()
): string | null {
	if (averageRating === null) return null;
	return new Intl.NumberFormat(locale, {
		minimumFractionDigits: 1,
		maximumFractionDigits: 1
	}).format(averageRating / 10);
}
