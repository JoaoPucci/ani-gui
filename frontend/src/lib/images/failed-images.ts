/**
 * The images that failed to load this session, by the address the
 * app holds for them (the upstream address, not the image proxy's).
 *
 * The record the heroes share with most frames that have a state of
 * their own for having no image: a hero's banner, cover and poster
 * (`$lib/hero/framing`), the hand-off card's cover and poster, an
 * episode tile's still, the sizes of a poster on a poster card, a
 * search result, a show page's masthead and the player's now-playing
 * block, an account's avatar. Each draws the first image it holds
 * that is not here, records a failure here when one fails, and so
 * falls to its next image, then to its plain state. None of them asks
 * for a recorded address again until the app is next started: a cover
 * a band saw fail is not drawn on a card, and a still or a poster
 * that failed once shows its plain state for the rest of the run.
 *
 * It is not the only record in the renderer. Home's Continue cards,
 * the player's start veil and the poster fan each keep their own,
 * which lasts as long as they are on screen.
 *
 * The set is reactive, so a surface that picked through it picks again
 * when a failure is recorded.
 */
import { SvelteSet } from 'svelte/reactivity';

/** Addresses that failed to load this session. */
export const failedImages = new SvelteSet<string>();

/** Record that `url` failed to load, so nothing draws it again. */
export function noteImageFailed(url: string): void {
	failedImages.add(url);
}

/** A new visit begins: the app has navigated. Not yet: the record is
 *  kept until the app is next started. */
export function beginImageVisit(): void {}

/** The app navigated from `from` to `to`. Not yet: nothing follows. */
export function noteImageNavigation(
	from: URL | null | undefined,
	to: URL | null | undefined
): void {
	void from;
	void to;
}

/** The first of `urls`, in order, that is set and has not failed; null
 *  when there is none, which is the surface's plain state. */
export function firstUnfailed(
	urls: readonly (string | null | undefined)[],
	failed: ReadonlySet<string> = failedImages
): string | null {
	for (const url of urls) if (url && !failed.has(url)) return url;
	return null;
}
