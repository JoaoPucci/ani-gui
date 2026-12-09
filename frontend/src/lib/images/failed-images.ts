/**
 * The images that failed to load on this visit to a page, by the
 * address the app holds for them (the upstream address, not the image
 * proxy's).
 *
 * The record the heroes share with most frames that have a state of
 * their own for having no image: a hero's banner, cover and poster
 * (`$lib/hero/framing`), the hand-off card's cover and poster, an
 * episode tile's still, the sizes of a poster on a poster card, a
 * search result, a show page's masthead and the player's now-playing
 * block, an account's avatar. Each draws the first image it holds
 * that is not here, records a failure here when one fails, and so
 * falls to its next image, then to its plain state.
 *
 * The record lasts one visit. While a page is on screen none of them
 * asks for a recorded address again, so a frame that fell to its
 * fallback keeps it. When the app navigates to another page the record
 * is emptied (`noteImageNavigation`, which the root layout calls after
 * every navigation), and every frame drawn from then on asks for its
 * first image again. A failure is as often the network as the image: a
 * drop while a page is drawn fails every size of every image on it,
 * and a record kept longer would leave those frames on their plain
 * state long after the network came back. Nothing is asked for on a
 * timer, and nothing listens for the network's return: the next
 * request is the one a navigation makes.
 *
 * A navigation that keeps the page, changing its query or its fragment
 * alone (a show's next page of episodes, the player's next episode, a
 * new search on Search), is the same visit: most of the page's frames
 * are still drawn, and asking again would swap a drawn fallback for an
 * image known to have failed. What that costs: a page the viewer does
 * not leave keeps its failures. The player keeps one path for a whole
 * sitting, so a still that failed there stays a numeral until the
 * viewer leaves the player, and a show that failed under one search
 * stays on its placeholder under the next. Only a failure raised while
 * its image is drawn is recorded: an image taken down before it
 * answers records nothing (`recordImageFailure`), and a frame drawn
 * after asks for the address again.
 *
 * It is not the only record in the renderer. Home's Continue cards,
 * the player's start veil and the poster fan each keep their own,
 * which lasts as long as they are on screen.
 *
 * The set is reactive, so a surface that picked through it picks again
 * when a failure is recorded, and when the record is emptied: a frame
 * that outlives the navigation (the topbar's account chip) asks again
 * then.
 */
import { SvelteSet } from 'svelte/reactivity';

import { imageEventAction } from './image-events';

/** Addresses that failed to load on this visit. */
export const failedImages = new SvelteSet<string>();

/** Record that `url` failed to load, so nothing draws it again on this
 *  visit. */
export function noteImageFailed(url: string): void {
	failedImages.add(url);
}

/** Svelte action: records the address an image was drawn from when
 *  the image fails to load it, while the image is on the page
 *  (`use:recordImageFailure={address}`). An image that fails after it
 *  was taken down records nothing: by then the app may be on its next
 *  visit, which the failure is not part of (./image-events). */
export const recordImageFailure = imageEventAction<string>('error', noteImageFailed);

/** A new visit begins: nothing has failed on it yet. */
export function beginImageVisit(): void {
	failedImages.clear();
}

/** The app navigated from `from` (null for the app's first page) to
 *  `to`. A navigation to another page begins a visit; one that keeps
 *  the page is the same visit. */
export function noteImageNavigation(
	from: URL | null | undefined,
	to: URL | null | undefined
): void {
	if (from?.pathname !== to?.pathname) beginImageVisit();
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
