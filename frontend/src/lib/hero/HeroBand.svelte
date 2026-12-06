<!--
  A show's hero band: the banner that runs edge to edge behind the
  topbar and the rail at the head of a show's page and of a franchise's
  page, with the page's masthead rising into its foot.

  Which image it draws and how it frames it is `./band` (the picker in
  `./framing` under the stored preferences in `./prefs`): AniList's
  banner, Kitsu's cover, then the poster, blurred, then the show's
  accent alone. An image that fails to load is passed over for the
  next. While the diagnostics page's toggle is on, the framing switch
  sits inside the band, and a choice made there applies at once and is
  kept for the next load.

  `art` is null while the show loads: the band then holds its place as
  a skeleton. The band's accent is the page's (`--accent`).
-->
<script lang="ts">
	import { heroParallaxTransform, followScroll } from '$lib/motion/parallax';
	import { reducedMotion } from '$lib/motion/reduced-motion.svelte';

	import { heroBandView } from './band';
	import {
		failedHeroImages,
		heroImageRatios,
		noteHeroImageFailed,
		noteHeroImageSize,
		type HeroImageInput
	} from './framing';
	import HeroFramingSwitch from './HeroFramingSwitch.svelte';
	import { browserStorage, loadHeroPrefs, saveHeroPrefs, type HeroPrefs } from './prefs';

	let {
		art,
		showId = ''
	}: {
		/** The show's artwork, or null while it loads. */
		art: HeroImageInput | null;
		/** The show the artwork is of: its image's measured shape is kept
		 *  under it (`./framing`), so one show's is never used for the
		 *  next, and is there when the show is drawn again. */
		showId?: string;
	} = $props();

	let prefs = $state(loadHeroPrefs(browserStorage()));
	function choosePrefs(next: HeroPrefs) {
		prefs = next;
		saveHeroPrefs(browserStorage(), next);
	}

	const band = $derived(art ? heroBandView(art, prefs, failedHeroImages) : null);

	// The image's own shape, once it decodes: the framings that show it
	// whole size its box from it.
	function onLoad(e: Event) {
		const img = e.currentTarget as HTMLImageElement;
		noteHeroImageSize(showId, img.naturalWidth, img.naturalHeight);
	}

	let scrollY = $state(0);
	$effect(() => followScroll(window, (y) => (scrollY = y)));

	// The parallax holds still under reduced motion; reading the
	// preference here makes the transform follow a change to it.
	function transform(y: number, isCover: boolean): string {
		return heroParallaxTransform(y, isCover, reducedMotion.current);
	}
</script>

<div class="hero-frame">
	{#if band === null}
		<section class="hero hero-skeleton" aria-busy="true">
			<div class="hero-img hero-skeleton-img"></div>
		</section>
	{:else}
		<section
			class="hero"
			class:hero-fallback={!band.isCover}
			class:framing-contain={band.framing === 'contain'}
			class:framing-pillar={band.framing === 'pillar'}
			class:framing-focus={band.framing === 'focus'}
		>
			{#if band.backdrop}
				<img
					class="hero-backdrop"
					src={band.url}
					alt=""
					style:transform={`${transform(scrollY, true)} scale(1.22)`}
				/>
			{/if}
			{#if band.url}
				<img
					class="hero-img"
					src={band.url}
					alt=""
					style:transform={transform(scrollY, band.isCover)}
					style:--ratio={heroImageRatios.get(showId)}
					onload={onLoad}
					onerror={() => band.raw && noteHeroImageFailed(band.raw)}
				/>
			{/if}
			<div class="hero-scrim" aria-hidden="true"></div>
			{#if !band.isCover}
				<div class="hero-grain" aria-hidden="true"></div>
			{/if}
			{#if prefs.controls}
				<HeroFramingSwitch {prefs} origin={band.origin} onchoose={choosePrefs} />
			{/if}
		</section>
	{/if}
</div>

<style>
	/* The frame holds the band's place: it escapes the layout's
	   inline gutters AND the rail column on the left so the banner
	   spreads behind the glassy rail too (the rail's backdrop-blur
	   frosts whatever shows through). Right side just escapes the
	   gutter — there's no chrome there to bleed behind.
	   It also clips. The band below arrives scaled up and settles to
	   its own size; a transformed box adds to the page's scrollable
	   overflow unless an ancestor clips it, and the frame is the
	   nearest box exactly the band's size. Without it the page grew a
	   horizontal scrollbar for as long as the entry lasted. Once the
	   page has settled the frame reaches the window's edges on three
	   sides, and the band's foot fades out under its mask, so the clip
	   takes nothing a reader could see. `clip`, not `hidden`, so the frame does not become a
	   scroll container. */
	.hero-frame {
		overflow: clip;
		margin-inline-start: calc(-1 * (var(--space-7) + var(--rail-width)));
		margin-inline-end: calc(-1 * var(--space-7));
		inline-size: calc(100% + 2 * var(--space-7) + var(--rail-width));
		/* Bleed under the glassy topbar: pull the banner up by the
		   topbar's block size so it spreads behind the chrome and
		   the topbar's backdrop-blur frosts the visible portion.
		   margin-block-end below compensates so the masthead under
		   the hero stays at its original y. */
		margin-block-start: calc(-1 * var(--topbar-h));
		/* Compensate for the negative margin-block-start above so the
		   masthead beneath the hero stays at its original y. */
		margin-block-end: calc(var(--space-7) + var(--topbar-h));
	}
	.hero {
		position: relative;
		aspect-ratio: var(--hero-aspect);
		overflow: hidden;
		/* Per-anime accent gradient shows through when Kitsu has no
		   cover, no poster, and no episode thumbnail — the show
		   still gets a branded backdrop instead of dead grey. The
		   <img> below paints over this when available. */
		background:
			radial-gradient(
				ellipse 80% 60% at 30% 30%,
				color-mix(in oklab, var(--accent) 35%, var(--ink-050)) 0%,
				color-mix(in oklab, var(--accent) 12%, var(--ink-050)) 45%,
				var(--ink-050) 100%
			),
			var(--ink-050);
		/* Bleed the banner image down into the masthead area: mask
		   the bottom 30% of the hero to transparent so the image
		   fades over the page background. The masthead then pulls
		   up further (its own margin-block-start) so its content
		   overlaps the faded zone — banner appears to continue
		   behind the metadata, blurring out as it goes. */
		mask-image: linear-gradient(180deg, #000 0%, #000 70%, transparent 100%);
		-webkit-mask-image: linear-gradient(180deg, #000 0%, #000 70%, transparent 100%);
		/* Hero scales up subtly on entry — feels like the cover comes
		   forward to the screen, per user's M3.7-era request. */
		animation: detail-hero-enter var(--dur-slow) var(--ease-out-soft) both;
	}
	@keyframes detail-hero-enter {
		from {
			transform: scale(1.04);
			filter: brightness(0.7);
		}
		to {
			transform: scale(1);
			filter: brightness(1);
		}
	}
	.hero-img {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		object-position: center 30%;
		will-change: transform;
		animation: hero-in var(--dur-slow) var(--ease-out-soft) both;
	}
	@keyframes hero-in {
		from {
			opacity: 0;
		}
		to {
			opacity: 1;
		}
	}
	.hero-fallback .hero-img {
		filter: blur(28px) brightness(0.55) saturate(0.85);
	}
	.hero-scrim {
		position: absolute;
		inset: 0;
		background:
			linear-gradient(
				180deg,
				color-mix(in oklab, var(--ink-000) 25%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 0%, transparent) 35%,
				color-mix(in oklab, var(--ink-000) 60%, transparent) 75%,
				var(--ink-000) 100%
			),
			linear-gradient(
				90deg,
				color-mix(in oklab, var(--ink-000) 60%, transparent) 0%,
				color-mix(in oklab, var(--ink-000) 0%, transparent) 35%
			);
		pointer-events: none;
	}
	/* Under the framings beyond the top crop (./framing) the
	   band's fade shortens to the strip the masthead's text sits on,
	   and the darkening keeps to that strip plus a thin band under the
	   topbar. */
	.hero.framing-contain,
	.hero.framing-pillar,
	.hero.framing-focus {
		mask-image: linear-gradient(180deg, #000 0%, #000 84%, transparent 100%);
		-webkit-mask-image: linear-gradient(180deg, #000 0%, #000 84%, transparent 100%);
		container-type: size;
	}
	.framing-contain .hero-scrim,
	.framing-pillar .hero-scrim,
	.framing-focus .hero-scrim {
		background:
			linear-gradient(
				180deg,
				color-mix(in oklab, var(--ink-000) 45%, transparent) 0%,
				transparent calc(var(--topbar-h) * 2)
			),
			linear-gradient(
				180deg,
				transparent 70%,
				color-mix(in oklab, var(--ink-000) 55%, transparent) 100%
			);
	}
	.hero.framing-focus:not(.hero-fallback) .hero-img {
		object-position: 50% 50%;
	}
	.hero-backdrop {
		position: absolute;
		inset: 0;
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
		filter: blur(44px) brightness(0.28) saturate(1.1);
		animation: hero-in var(--dur-slow) var(--ease-out-soft) both;
	}
	/* Fill the height: the whole upload at the band's full height,
	   centred — pillarboxed over its backdrop when narrower than the
	   band, cropped at the sides only when wider. */
	.hero.framing-pillar:not(.hero-fallback) .hero-img {
		--ratio: 4.2;
		inset-block: 0;
		inset-inline-start: calc(50% - 100cqb * var(--ratio) / 2);
		block-size: 100cqb;
		inline-size: calc(100cqb * var(--ratio));
		max-inline-size: none;
		object-fit: cover;
		mask-image: linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent);
	}
	.hero.framing-contain:not(.hero-fallback) .hero-img {
		inset: 0;
		margin: auto;
		/* Until the image decodes and its own ratio arrives inline. */
		--ratio: 4.2;
		inline-size: min(100cqi, 100cqb * var(--ratio));
		block-size: auto;
		aspect-ratio: auto var(--ratio);
		object-fit: cover;
		mask-image:
			linear-gradient(90deg, transparent, #000 4%, #000 96%, transparent),
			linear-gradient(180deg, transparent, #000 12%, #000 88%, transparent);
		mask-composite: intersect;
	}
	.hero-grain {
		position: absolute;
		inset: 0;
		opacity: 0.18;
		pointer-events: none;
		background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/><feColorMatrix values='0 0 0 0 1  0 0 0 0 1  0 0 0 0 1  0 0 0 0.6 0'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>");
		background-size: 160px 160px;
		mix-blend-mode: overlay;
	}

	/* — The band's skeleton, while the show loads. */
	.hero-skeleton-img {
		inline-size: 100%;
		block-size: 100%;
		background: var(--ink-100);
		animation: pulse 1.6s var(--ease-in-out) infinite;
	}
	@keyframes pulse {
		0%,
		100% {
			opacity: 1;
		}
		50% {
			opacity: 0.55;
		}
	}
	/* A forced-colours theme (a Windows contrast theme) paints every
	   fill in its canvas colour, and a placeholder drawn by fills alone
	   would leave the band looking empty while it loads. There it draws
	   its outline in the theme's grey text colour instead. */
	@media (forced-colors: active) {
		.hero-skeleton-img {
			border: 1px solid GrayText;
		}
	}
</style>
