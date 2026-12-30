/**
 * Hand-curated credits surfaced by the About page.
 *
 * Scope: the bits the About page is actually about — the upstream
 * binaries the packages ship or fetch so playback and downloads work
 * without the user installing anything, and editorial assets (the
 * Lottie animation, the typefaces). Frontend + backend
 * dep lists are not credited here — they are dev-facing, and
 * surfacing them turned the page into a build dashboard rather than
 * an "about this app" surface.
 *
 * When a platform fetcher gains or loses an entry, or an asset is
 * swapped, update this list too. The obligation runs both ways: a
 * tool credited here that nothing spawns tells the reader the app
 * needs something it never invokes, which is how fzf and aria2c
 * outlived the script that used them.
 *
 * Display-only data that is a proper name (tool name / version /
 * license / author / url) is hard-coded.
 * Visitor-facing description strings live in the i18n message
 * bundle and are looked up by the page via the `noteId`
 * discriminant. The data module never carries user-visible English
 * copy directly — that would defeat localization for the same
 * reason Paraglide exists.
 */

import { m } from '$lib/paraglide/messages';

export type BundledToolNoteId = 'curl_impersonate' | 'cacert' | 'yt_dlp' | 'ffmpeg';

export interface BundledTool {
	/** Display label — the upstream's own name, or the dependency's
	 *  id where it has no product name (ca-certificates). */
	name: string;
	/** Version string as it appears in the manifest. `null` when
	 *  the platforms don't ship one version (ffmpeg: the Windows
	 *  installer downloads a pinned build, Linux takes whatever the
	 *  distro ships). */
	version: string | null;
	/** SPDX license id (or a free-text combo for dual-licensed
	 *  upstreams). */
	license: string;
	/** Canonical upstream URL — repo or homepage. */
	url: string;
	/** Paraglide-key suffix the page maps to its localized
	 *  description. Adding an entry here means adding a matching
	 *  `about_bundled_tool_note_<noteId>` key in every locale's
	 *  about.json. */
	noteId: BundledToolNoteId;
	/** Where a binary the Windows installer downloads at install time
	 *  is built, and its upstream source. Present only for those. */
	provenance?: BuildProvenance;
}

/** The published build and the upstream source for one binary the
 *  Windows installer downloads at install time. */
export interface BuildProvenance {
	/** The build's version, as the fetcher pins it. */
	version: string;
	/** The page the build is published on — the release the
	 *  installer downloads it from. */
	buildUrl: string;
	/** The upstream source at the matching tag. */
	sourceUrl: string;
}

/** The ffmpeg build the Windows installer downloads at install time.
 *  Must equal the version `INSTALL_TIME_DEPS` in fetch-windows-deps.mjs
 *  pins; credits.test.ts imports the fetcher and holds the two
 *  together. */
export const FFMPEG_WINDOWS_BUILD = '7.1.1';

/** The build page and source for gyan.dev's ffmpeg essentials build `version`:
 *  its GitHub release, and FFmpeg's own `n<version>` tag. Derived from
 *  the version alone so the links cannot name a different build. */
export function ffmpegProvenance(version: string): BuildProvenance {
	return {
		version,
		buildUrl: `https://github.com/GyanD/codexffmpeg/releases/tag/${version}`,
		sourceUrl: `https://github.com/FFmpeg/FFmpeg/tree/n${version}`
	};
}

/** Tools the packages bundle or recommend so playback and downloads
 *  work without the user installing anything by hand. Versions track
 *  what `fetch-linux-deps.mjs` / `fetch-windows-deps.mjs` pin — the
 *  two stage the same set, so one version here covers both. ffmpeg is
 *  the exception: no package carries it — the Windows installer
 *  downloads it at install time, and Linux takes the distribution's —
 *  so its version is `null`. ca-certificates is the other: only the
 *  Windows package stages it, so its version is that bundle's date,
 *  and Linux uses the distribution's. */
export const BUNDLED_TOOLS: BundledTool[] = [
	{
		// The transport the native resolver spawns. The provider
		// fingerprints TLS and answers a plain curl with an
		// interstitial, so without this nothing resolves at all.
		name: 'curl-impersonate',
		version: '2.0.0',
		license: 'MIT',
		url: 'https://github.com/lexiforest/curl-impersonate',
		noteId: 'curl_impersonate'
	},
	{
		// Windows only: the CA bundle that transport verifies with,
		// beside the Windows certificate store. A fresh Windows has not
		// downloaded most root certificates yet, and only Windows' own
		// crypto stack makes it, which the transport never uses.
		name: 'ca-certificates',
		version: '2026-11-05',
		license: 'MPL-2.0',
		url: 'https://curl.se/docs/caextract.html',
		noteId: 'cacert'
	},
	{
		// The downloader. Preferred over ffmpeg when both are present:
		// it retries fragments indefinitely and pulls sixteen at once,
		// where ffmpeg does one stream copy with no retries.
		name: 'yt-dlp',
		version: '2025.09.26',
		// i18n-ignore: a license's own name
		license: 'Unlicense',
		url: 'https://github.com/yt-dlp/yt-dlp',
		noteId: 'yt_dlp'
	},
	{
		name: 'ffmpeg',
		version: null,
		license: 'LGPL-2.1+ / GPL',
		url: 'https://ffmpeg.org/',
		noteId: 'ffmpeg',
		// The build the Windows installer downloads at install time
		// (Linux takes the distribution's).
		provenance: ffmpegProvenance(FFMPEG_WINDOWS_BUILD)
	}
];

/** Assets the page credits separately from upstream binaries —
 *  illustrations, animations, fonts that aren't shipped as separate
 *  packages but are baked into the bundle. */
export type AssetNoteId =
	| 'lottie_loading'
	| 'font_fraunces'
	| 'font_inter'
	| 'font_plex_mono'
	| 'font_literata';

export interface AssetCredit {
	/** Stable identifier for the entry. A typeface's is its own name,
	 *  which the page shows as its label; any other asset's label comes
	 *  from the catalogue, in the reader's locale (`assetName`). */
	name: string;
	/** Author or studio name. */
	author: string;
	/** Optional URL pointing at the author's profile / homepage. When
	 *  present, the page renders the author name as a link — gives
	 *  the creator a proper backlink in addition to the asset URL. */
	authorUrl?: string;
	/** SPDX license id where applicable; free-text where the source
	 *  uses a custom license. */
	license: string;
	/** Canonical source URL (the asset itself). */
	url: string;
	/** Paraglide-key suffix the page maps to its localized
	 *  description. */
	noteId: AssetNoteId;
}

export const ASSETS: AssetCredit[] = [
	{
		// LottieFiles' canonical title for this animation isn't exposed
		// outside their UI (the URL slug is just "loading"), so the page
		// shows a descriptive label from the catalogue (`assetName`);
		// this `name` is only the entry's identifier. The URL is the
		// link of record.
		name: 'lottie-loading',
		// i18n-ignore: the author's name
		author: 'Pickyourtrail',
		authorUrl: 'https://lottiefiles.com/pickyourtrail',
		// i18n-ignore: a license's own name, like an SPDX id
		license: 'Lottie Simple License',
		url: 'https://lottiefiles.com/free-animation/loading-OkRMnK50fl',
		noteId: 'lottie_loading'
	},
	// The typefaces the app ships (static/fonts, beside their licences;
	// $lib/design/tokens.css declares them). Each is credited by its
	// own name; credits.test.ts holds this list to the @font-face rules.
	{
		// i18n-ignore: the typeface's own name
		name: 'Fraunces',
		// i18n-ignore: the foundry's name
		author: 'Undercase Type',
		license: 'OFL-1.1',
		url: 'https://github.com/undercasetype/Fraunces',
		noteId: 'font_fraunces'
	},
	{
		// i18n-ignore: the typeface's own name
		name: 'Inter',
		// i18n-ignore: the designer's name
		author: 'Rasmus Andersson',
		license: 'OFL-1.1',
		url: 'https://github.com/rsms/inter',
		noteId: 'font_inter'
	},
	{
		name: 'IBM Plex Mono',
		author: 'IBM',
		license: 'OFL-1.1',
		url: 'https://github.com/IBM/plex',
		noteId: 'font_plex_mono'
	},
	{
		// i18n-ignore: the typeface's own name
		name: 'Literata',
		// i18n-ignore: the foundry's name
		author: 'TypeTogether',
		license: 'OFL-1.1',
		url: 'https://github.com/googlefonts/literata',
		noteId: 'font_literata'
	}
];

/** The label the About page shows for an asset: a typeface's own name,
 *  the same in every language, or for an asset known by a description,
 *  the catalogue's, in the reader's locale. */
export function assetName(id: AssetNoteId): string {
	switch (id) {
		case 'lottie_loading':
			return m.about_asset_name_lottie_loading();
		case 'font_fraunces':
		case 'font_inter':
		case 'font_plex_mono':
		case 'font_literata':
			return ASSETS.find((a) => a.noteId === id)?.name ?? id;
	}
}

/** Donation address — single source of truth for the donate block
 *  and the eth.test fixture. EIP-55 mixed-case for display. */
export const DONATION_ETH_ADDRESS = '0x097cD53Dc5Dda28c4f6A4431EA014916891beC02';
