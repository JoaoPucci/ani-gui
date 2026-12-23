/**
 * The play cache's keys ($lib/play/play-cache): which play requests
 * would resolve to the same session. Split from the cache for the
 * per-file complexity bar.
 */

import type { VersionKind } from '$lib/api';

/** Opaque cache key. Constructed via {@link makeKey}. */
export type CacheKey = string & { readonly __brand: 'PlayCacheKey' };

/**
 * Build a stable, deterministic key from the axes that decide
 * whether two `play()` requests would resolve to the same session.
 * The mode matters because the backend resolves a different embed URL
 * for each — the quality does not, since every play gets the master;
 * the version because each version of a show is
 * its own listing, so a session warmed for one must never answer a
 * request naming another — or naming none. The captions choice because
 * the backend keeps the subtitle tracks a listing past its cap has room
 * for by it, so a session cut for one need not carry the language
 * another names.
 */
export function makeKey(
	showId: string,
	episode: number,
	mode: string,
	version?: VersionKind,
	guessRow?: string,
	caption?: string,
	cardRow?: string,
	place?: number
): CacheKey {
	// A guessed card's plays ask whether they landed on that card's own
	// listing, and a card's play no guess opened whether it keeps the
	// line's show (`line_kept`): a session fired by any other caller never
	// answered that for this row. The rows and the captions choice go
	// before the version, which stays the key's last axis
	// (clearBackgroundForOtherVersions).
	const axes: string[] = [showId, String(episode), mode];
	if (guessRow) axes.push(`guess=${encodeURIComponent(guessRow)}`);
	if (cardRow) axes.push(`card=${encodeURIComponent(cardRow)}`);
	if (caption) axes.push(`cc=${encodeURIComponent(caption)}`);
	// A play asked for a place in a later episode may be answered with
	// that episode instead ($lib/play/opened-inside): a session fired
	// for the episode alone never was.
	if (place !== undefined) axes.push(`place=${place}`);
	axes.push(version ?? '');
	return axes.join('|') as CacheKey;
}
