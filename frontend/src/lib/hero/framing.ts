/**
 * Which image a hero renders, from the show's artwork and the stored
 * preferences (`./prefs`): AniList's banner first under the AniList
 * source, then Kitsu's cover, then the poster — passing over any URL
 * that has failed to load on this visit to the page.
 */

import { SvelteMap } from 'svelte/reactivity';

import { imageEventAction } from '$lib/images/image-events';
import type { HeroPrefs } from './prefs';

export type HeroOrigin = 'anilist' | 'kitsu' | 'poster';

export interface HeroPick {
	url: string | null;
	isCover: boolean;
	origin: HeroOrigin | null;
}

interface ImageBag {
	tiny?: string | null;
	small?: string | null;
	medium?: string | null;
	large?: string | null;
	original?: string | null;
}

export interface HeroImageInput {
	anilist_banner?: string | null;
	cover_image: ImageBag | null;
	poster_image: ImageBag | null;
}

type Slot = keyof ImageBag;

function firstOf(
	bag: ImageBag | null,
	order: readonly Slot[],
	failed: ReadonlySet<string>
): string | null {
	if (!bag) return null;
	for (const slot of order) {
		const v = bag[slot];
		if (v != null && !failed.has(v)) return v;
	}
	return null;
}

const NO_FAILURES: ReadonlySet<string> = new Set();

const COVER_ORDER: Record<'home' | 'detail', readonly Slot[]> = {
	home: ['large', 'original', 'small'],
	detail: ['large', 'small', 'original']
};
const COVER_WHOLE: readonly Slot[] = ['original', 'large', 'small'];
const POSTER_ORDER: Record<'home' | 'detail', readonly Slot[]> = {
	home: ['large', 'original', 'medium'],
	detail: ['large', 'medium', 'original']
};

/** Image URLs that failed to load on this visit to the page. A hero
 *  skips them; nothing retries one until the app navigates to another
 *  page. The record is the app's one (`$lib/images/failed-images`),
 *  which the tiles that have an image to fall to read and write as
 *  well. */
export {
	failedImages as failedHeroImages,
	noteImageFailed as noteHeroImageFailed,
	recordImageFailure as recordHeroImageFailure
} from '$lib/images/failed-images';

/**
 * The image a hero renders. `surface` keeps each page's existing slot
 * order for the `top` and `focus` framings; `contain` and `pillar`
 * prefer the cover's `original`, the whole upload, since Kitsu's sized
 * covers are themselves centre crops of it. URLs in `failed` are
 * passed over for the next in order.
 */
export function pickHeroImage(
	d: HeroImageInput,
	prefs: Pick<HeroPrefs, 'framing' | 'source'>,
	surface: 'home' | 'detail',
	failed: ReadonlySet<string> = NO_FAILURES
): HeroPick {
	const banner = d.anilist_banner;
	if (prefs.source === 'anilist' && banner && !failed.has(banner)) {
		return { url: banner, isCover: true, origin: 'anilist' };
	}
	const cover = firstOf(
		d.cover_image,
		prefs.framing === 'contain' || prefs.framing === 'pillar' ? COVER_WHOLE : COVER_ORDER[surface],
		failed
	);
	if (cover !== null) {
		// The backend fills a null Kitsu cover with AniList's banner.
		const origin = cover === banner ? 'anilist' : 'kitsu';
		return { url: cover, isCover: true, origin };
	}
	const poster = firstOf(d.poster_image, POSTER_ORDER[surface], failed);
	if (poster !== null) return { url: poster, isCover: false, origin: 'poster' };
	return { url: null, isCover: false, origin: null };
}

/** Natural aspect ratio of a loaded image, or `null` when unknown. */
export function naturalRatio(width: number, height: number): number | null {
	return width > 0 && height > 0 ? width / height : null;
}

/** The measured shape of each band image, by the address the band
 *  draws it from, for this session. Kept outside the band
 *  (`./HeroBand.svelte`), which is mounted afresh for each show and on
 *  each page: a show opened again, or its franchise page opened after
 *  it, draws the same image at its own shape from the first frame
 *  instead of at a guess until it has loaded again. By image, not by
 *  show: a show's banner, cover and poster are not one shape. */
export const heroImageRatios = new SvelteMap<string, number>();

/** Record that the image at `address` decoded at `width` by `height`.
 *  An image that has not decoded leaves what was measured before. */
export function noteHeroImageSize(address: string, width: number, height: number): void {
	const ratio = naturalRatio(width, height);
	if (ratio !== null) heroImageRatios.set(address, ratio);
}

/** Svelte action: measures a band image as it loads, under the address
 *  it was drawn from (`use:measureHeroImage={address}`), while it is on
 *  the page (`$lib/images/image-events`). */
export const measureHeroImage = imageEventAction<string>('load', (address, img) =>
	noteHeroImageSize(address, img.naturalWidth, img.naturalHeight)
);
