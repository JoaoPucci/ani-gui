/**
 * What a show's hero band draws, from the show's artwork and the
 * stored preferences (`./prefs`): the image `./framing` picks, as the
 * page asks the image proxy for it, the framing it is drawn in, and
 * whether a blurred copy of it fills the band behind it.
 * `./HeroBand.svelte` renders the band from this.
 */

import { imageProxyUrl } from '$lib/api';

import { pickHeroImage, type HeroImageInput, type HeroOrigin } from './framing';
import type { HeroFraming, HeroPrefs } from './prefs';

export interface HeroBandView {
	/** The image's address at the image proxy, or null when there is
	 *  no image left to draw. */
	url: string | null;
	/** The upstream URL `url` proxies: a load failure is noted against
	 *  it, and the next pick passes it over. */
	raw: string | null;
	/** Where the image comes from, for the framing switch's readout. */
	origin: HeroOrigin | null;
	/** Whether the image is a banner or a cover. The poster, the
	 *  fallback, is drawn blurred whatever the framing. */
	isCover: boolean;
	/** The framing a banner or a cover is drawn in; null for the
	 *  poster and for no image, which take none. */
	framing: HeroFraming | null;
	/** Whether a blurred copy of the image fills the band behind it:
	 *  under the framings that can leave the band's sides bare, when
	 *  there is an address to draw it from. */
	backdrop: boolean;
}

/** The band for `art` under `prefs`, passing over the URLs in `failed`. */
export function heroBandView(
	art: HeroImageInput,
	prefs: Pick<HeroPrefs, 'framing' | 'source'>,
	failed: ReadonlySet<string>
): HeroBandView {
	const pick = pickHeroImage(art, prefs, 'detail', failed);
	const framing = pick.isCover ? prefs.framing : null;
	const url = imageProxyUrl(pick.url);
	return {
		url,
		raw: pick.url,
		origin: pick.origin,
		isCover: pick.isCover,
		framing,
		backdrop: url !== null && (framing === 'contain' || framing === 'pillar')
	};
}
