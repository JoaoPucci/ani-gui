<!--
  Root layout — the app shell.
  - Imports tokens.css globally (hotfix from M3.1: ensures the warm-ink
    baseline applies on /, not just on routes that imported it themselves).
    The client hook imports it too, so the faces it declares are there
    before the hook loads them (hooks.client.ts).
  - Persistent narrow left rail with home / search / continue / settings
    / diagnostics. Active item gets a 2px accent rule and bone-100 type;
    everything else is hairlined and quiet.
  - Sticky glassy topbar across all routes: the breadcrumb on the left
    (hidden when there's no in-app page to go back to), persistent
    search input on the right. Pressing Enter routes to /search?q=…
    so the field works from any page. Removes per-route topbars whose
    back buttons jumped around between pages.
  - Wires the favicon via <svelte:head>.
  - Same chrome (rail + topbar) applies everywhere, including /play, so
    navigation is consistent (the player page used to be full-bleed,
    which left users without a way to search or jump back to home).
-->
<script lang="ts">
	import '$lib/design/tokens.css';
	import { onDestroy, onMount } from 'svelte';
	import { pendingWrites } from '$lib/settings/pending-writes';
	import { createLiveSearch } from '$lib/topbar/live-search';
	import { signalAppReady } from '$lib/app-ready';
	import { markRouterReady } from '$lib/router-ready';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { afterNavigate, goto, replaceState } from '$app/navigation';
	import Icon from '$lib/components/Icon.svelte';
	import Breadcrumb from '$lib/components/Breadcrumb.svelte';
	import { subtypeLabel } from '$lib/search/subtype-label';
	import { m } from '$lib/paraglide/messages';
	import { breadcrumb, withSearchOrigin } from '$lib/breadcrumb';
	import { searchOrigin } from '$lib/search-origin';
	import { pageTrail } from '$lib/page-trail';
	import {
		imageProxyUrl,
		kitsuSearch,
		settingsGet,
		type Config,
		type KitsuAnimeRef
	} from '$lib/api';
	import { liveResultsFilter } from '$lib/availability/surface-filters';
	import { createCardVerdicts, verdictAttr } from '$lib/availability/card-verdicts';
	import { liveHitLine, noVideo } from '$lib/search/no-video';
	import { flagOn } from '$lib/flags';
	import { secretHeaders } from '$lib/backend/secret';
	import AccountChip from '$lib/components/AccountChip.svelte';
	import WindowControls from '$lib/components/WindowControls.svelte';
	import { parsePrimaryProvider } from '$lib/account/chip-descriptor';
	import { primaryAccountStore } from '$lib/account/primary-store.svelte';
	import DownloadDock from '$lib/components/DownloadDock.svelte';
	import DownloadBar from '$lib/components/DownloadBar.svelte';
	import ToastHost from '$lib/components/ToastHost.svelte';
	import OnboardHost from '$lib/onboarding/OnboardHost.svelte';
	import ErrorOverlay from '$lib/components/ErrorOverlay.svelte';
	import { isModalOpen } from '$lib/components/modal-layer';
	import UpdateBadge from '$lib/components/UpdateBadge.svelte';
	import UpdateDialog from '$lib/components/UpdateDialog.svelte';
	import { downloadFailureStore } from '$lib/download/failure-store.svelte';
	import { selectFfmpegMissingCopy } from '$lib/download/ffmpeg-missing-copy';
	import { checkForUpdate } from '$lib/update/check';
	import { checkOnLaunch } from '$lib/update/launch-check';
	import { updateStore } from '$lib/update/store.svelte';
	import { APP_VERSION as appVersion, APP_VERSION_LABEL as appVersionLabel } from '$lib/version';
	import { accountStore } from '$lib/account/store.svelte';
	import { ExpiryToastTracker } from '$lib/account/expiry-toast';
	import { signInToastCopy } from '$lib/account/sign-in-toast-copy';
	import { needsRenewalRetry, RenewalRetry } from '$lib/account/renewal-retry';
	import { KeyringWaitNotice } from '$lib/account/keyring-wait';
	import { toastStore } from '$lib/toasts/store.svelte';
	import { downloadStore } from '$lib/download/store.svelte';
	import { afterNavigation, shouldShowBackButton, type NavType } from '$lib/history/nav-depth';
	import { probeScope } from '$lib/availability/probe-scope';
	import { noteImageNavigation } from '$lib/images/failed-images';
	import { foldRow } from '$lib/topbar/fold-action';
	import { TITLE_MIN_REM } from '$lib/topbar/fold';
	import {
		cycleSelectedIdx,
		decideEnterAction,
		freshConfigOrLast,
		shouldRenderDropdown
	} from '$lib/topbar/dropdown';
	import {
		RECENT_LIMIT,
		RECENT_STORAGE_KEY,
		mergeRecents,
		parseStoredRecents,
		saveRecents
	} from '$lib/topbar/recent-searches';
	import { browserStorage } from '$lib/hero/prefs';

	let { children } = $props();

	// Push the active-download count to Electron main on every
	// change. Main caches the latest value and reads it at close
	// time to decide whether to prompt the user before quitting.
	// `active` filters items by pending/queued/active status — which
	// is exactly the set whose work would be lost on quit.
	$effect(() => {
		const count = downloadStore.active.length;
		if (typeof window !== 'undefined') window.aniGui?.notifyActiveDownloads?.(count);
	});
	// The window's close waits for the settings writes still to send
	// ($lib/settings/pending-writes): main asks, the writes are flushed.
	onMount(() => {
		window.aniGui?.settings?.onFlush(() => pendingWrites.flush());
	});

	// Routes where the chrome should yield to content.
	// Use the route id (e.g. "/", "/search", "/anime/[id]") instead of the
	// raw pathname — the static adapter sometimes serves "/index.html" on
	// the very first paint, which made the Home rail item not light up
	// until the user clicked it. route.id always resolves to the matched
	// route pattern, including for the home page.
	const routeId = $derived<string>(page.route?.id ?? page.url.pathname);
	const isHome = $derived(routeId === '/');
	const isSearch = $derived(routeId.startsWith('/search'));
	const isAccount = $derived(routeId.startsWith('/account'));
	const isSettings = $derived(routeId.startsWith('/settings'));
	const isDiagnostics = $derived(routeId.startsWith('/diagnostics'));
	const isAbout = $derived(routeId.startsWith('/about'));

	// Back-stack position. Layout adapter; the rules live in
	// `$lib/history/nav-depth` so they're unit-testable. We hand the
	// SvelteKit event, the entry's `page.state` and the browser's index
	// for the entry to afterNavigation, and write the stamp it returns
	// (the page an entry was opened from) through SvelteKit's shallow
	// routing so popstate can read it back from `page.state`.
	let canGoBack = $state(false);
	let navDepth = 0;
	// The address of the page behind this one, when the layout knows it.
	let navOrigin = $state<string | null>(null);
	// The page whose trail the layout last reset, for the top bar's fold.
	let trailPath = $state('');

	// The document says when its router listens for link clicks, for the
	// end-to-end suite's launch helper ($lib/router-ready).
	afterNavigate(({ type }) => markRouterReady(type));

	// Availability probes the page just left asked are aborted now
	// that the next page is up ($lib/availability/probe-scope).
	afterNavigate(() => probeScope.settle());

	// An image that failed on the page just left is asked for again on
	// this one ($lib/images/failed-images).
	afterNavigate(({ from, to }) => noteImageNavigation(from?.url, to?.url));

	afterNavigate(({ type, from, to }) => {
		if (typeof window === 'undefined') return;
		const out = afterNavigation({
			type: type as NavType,
			state: page.state ?? {},
			from: from?.url ?? null,
			to: to?.url ?? null,
			entry: 'navigation' in window ? (window.navigation.currentEntry?.index ?? null) : null,
			prev: { depth: navDepth, origin: navOrigin }
		});
		navDepth = out.depth;
		navOrigin = out.origin;
		if (out.stamp) {
			try {
				replaceState('', { ...page.state, ...out.stamp });
			} catch {
				// The history API can refuse a write (a privacy mode, or
				// Chromium's rate limit on history writes); non-fatal.
			}
		}
		canGoBack = shouldShowBackButton(navDepth);
		// Reset the breadcrumb to a default URL-only trail on every
		// navigation, keeping a trail the page on this address already
		// named itself with: SvelteKit runs this only after the page has
		// rendered, so a page that stayed mounted, or whose data landed
		// first, has named itself by now ($lib/page-trail).
		pageTrail.reset(page.url.pathname, page.route?.id ?? null);
		// The fold hears of the page now that its trail is reset: what
		// the trail drew on the way here gives way to it
		// ($lib/topbar/fold-action).
		trailPath = page.url.pathname;
	});

	// Sign-in notices: one pinned `warning` toast per provider whose
	// sign-in needs the user, saying what the renewal found (see
	// `$lib/account/expiry-toast`), dismissed the moment the provider
	// recovers (the user re-auths from `/account` or the chip popover)
	// and replaced when the renewal says something else. Re-runs on
	// every account-state or renewal-failure change, so the recovery
	// path doesn't need to know the toast exists. A renewal the tracker
	// did not answer is retried on a backoff while it waits.
	const expiryToastTracker = new ExpiryToastTracker();
	const renewalRetry = new RenewalRetry({
		needsRetry: () => needsRenewalRetry(accountStore.byProvider, accountStore.renewalFailure),
		retry: () => accountStore.refreshExpired(),
		setTimer: (fn, ms) => setTimeout(() => fn(), ms),
		clearTimer: (h) => clearTimeout(h as ReturnType<typeof setTimeout>)
	});
	onDestroy(() => renewalRetry.stop());
	$effect(() => {
		expiryToastTracker.sync(
			accountStore.byProvider,
			{
				push: (e) => {
					// i18n-ignore: provider names are proper nouns
					const providerLabel = e.provider === 'anilist' ? 'AniList' : e.provider.toUpperCase();
					const copy = signInToastCopy(e.notice, providerLabel);
					return toastStore.push({
						kind: 'warning',
						duration: null,
						message: copy.message,
						actionLabel: copy.actionLabel,
						onAction:
							copy.action === 'retry'
								? () => void accountStore.retryRenewal()
								: () => void goto(resolve('/account'))
					});
				},
				dismiss: (id) => toastStore.dismiss(id)
			},
			accountStore.renewalFailure
		);
		renewalRetry.sync();
	});

	// Keyring notice: pinned while a saved sign-in's keyring read runs
	// past its wait (see `$lib/account/keyring-wait`), so a signed-out
	// home is not taken for a lost sign-in; down when the read settles.
	const keyringWaitNotice = new KeyringWaitNotice();
	$effect(() => {
		keyringWaitNotice.sync(accountStore.keyringWaiting, {
			push: () =>
				toastStore.push({ kind: 'info', duration: null, message: m.account_keyring_waiting() }),
			dismiss: (id) => toastStore.dismiss(id)
		});
	});

	let topbarQuery = $state('');
	let topbarInputEl: HTMLInputElement | undefined = $state();
	const searchPlaceholder = $derived(
		isSearch ? m.app_search_refine_placeholder() : m.app_search_placeholder()
	);

	// User settings — loaded once at layout mount; the only field the
	// layout itself reads is `download_bottom_bar_enabled`, gating
	// whether the bottom progress strip mounts.
	let config = $state<Config | null>(null);
	void settingsGet()
		.then((c) => {
			config = c;
			// Seed the shared primary-tracker store so the topbar chip
			// reflects the persisted choice on cold launch.
			primaryAccountStore.set(parsePrimaryProvider(c.primary_account));
		})
		.catch(() => {});

	// — Live-results dropdown + recent searches + Cmd/Ctrl+K. —————————
	// Bundled together so a single `git revert HEAD` rolls them back if
	// they prove distracting. Each piece is small in isolation; the
	// volume of code here is mostly the dropdown UI.

	const LIVE_DEBOUNCE_MS = 250;
	const LIVE_MIN_CHARS = 2;
	const LIVE_MAX_HITS = 5;
	// RECENT_LIMIT + RECENT_STORAGE_KEY come from $lib/topbar/recent-searches
	// so the constants live next to the helpers that consume them.

	let liveResults = $state<KitsuAnimeRef[] | null>(null);
	// In the video sources' mode the live results keep every hit, each
	// carrying its kept verdict as `data-verdict`.
	const liveVerdicts = createCardVerdicts();
	const liveFilter = liveResultsFilter(flagOn('video_sources'), liveVerdicts);
	let liveBusy = $state(false);
	let liveError = $state(false);
	let dropdownOpen = $state(false);
	let selectedIdx = $state(-1);
	let recentSearches = $state<string[]>([]);
	let blurDismiss: ReturnType<typeof setTimeout> | null = null;

	onMount(() => {
		// The layout and its first route have mounted: the window may be
		// revealed once this frame is drawn (electron/lib/app-window.cjs).
		signalAppReady();
		try {
			recentSearches = parseStoredRecents(window.localStorage.getItem(RECENT_STORAGE_KEY));
		} catch {
			// localStorage unavailable — leave recentSearches empty.
		}

		// Hydrate the account store at app boot so every consumer
		// (home Watch Later rail, future topbar chip, expiry toast)
		// sees populated providers from their own onMount. Previously
		// only `/account/+page.svelte` called this, which meant a cold
		// launch directly to `/` left the rail blank for connected
		// users until they visited Accounts first.
		// `hydrate()` is asynchronous: the keyring may be locked or slow
		// to answer, and the page renders signed out until it does —
		// every consumer reads the store reactively. hydrate() seeds the
		// store from the OS keyring AND kicks off a silent refresh of any
		// expired-but-refreshable token (e.g. MAL's ~1h access token), so
		// the user isn't pushed through OAuth every hour.
		void accountStore.hydrate();

		// Update notifier — one-shot check on app open. Routes
		// through the local backend (`/api/update-check`); the
		// renderer never hits api.github.com directly because the
		// backend is the documented outbound HTTP boundary
		// (`docs/architecture.md`). The
		// `update_include_prereleases` setting (default true)
		// decides whether the backend counts pre-releases when it
		// picks the newest release with this platform's package.
		const localApiBase = window.aniGui?.apiBase ?? '';
		if (localApiBase) {
			void checkOnLaunch({
				settings: () => settingsGet(),
				check: (includePrereleases) =>
					checkForUpdate({
						currentVersion: appVersion,
						fetcher: window.fetch.bind(window),
						apiBase: localApiBase,
						headers: secretHeaders(),
						includePrereleases
					}),
				available: (release) => updateStore.setAvailable(release)
			});
		}
	});

	function persistRecents(q: string) {
		const next = mergeRecents(recentSearches, q, RECENT_LIMIT);
		recentSearches = next;
		// A storage that refuses keeps them for the session only.
		saveRecents(browserStorage(), next);
	}

	// The live search's transitions — when a search goes out, is
	// dropped or cancelled, and what the dropdown shows — live in
	// $lib/topbar/live-search; this hands it the calls and writes back
	// what it shows.
	const liveSearch = createLiveSearch({
		search: (q, signal) => kitsuSearch(q, { signal }),
		// Drop hits the availability cache already knows aren't on the
		// streaming source. Cache-only variant — no warm, no upstream
		// probes — since this path fires per settled keystroke and the
		// warm should originate from lower-frequency surfaces (home rows,
		// detail page). A hit is dropped as the home filter drops one:
		// only when no audio has it. The dropdown can briefly show fewer
		// than LIVE_MAX_HITS rows when filtering trims hits; over-fetching
		// to backfill is deliberately not done — the dropdown is a
		// quick-jump, not a complete listing.
		filter: liveFilter,
		currentQuery: () => topbarQuery.trim(),
		changed: (view) => {
			liveResults = view.results;
			liveBusy = view.busy;
			liveError = view.error;
		},
		debounceMs: LIVE_DEBOUNCE_MS,
		minChars: LIVE_MIN_CHARS,
		maxHits: LIVE_MAX_HITS
	});
	onDestroy(liveSearch.destroy);

	// Sync the topbar input with ?q= so navigating to /search shows
	// what was searched and the field stays editable.
	$effect(() => {
		if (isSearch) {
			topbarQuery = page.url.searchParams.get('q') ?? '';
		}
	});

	// "/" or Cmd/Ctrl+K focuses the topbar search from anywhere; Esc
	// blurs it. Skip "/" when the user is already typing in another
	// field — Cmd/Ctrl+K still wins because it's a deliberate chord.
	$effect(() => {
		if (typeof window === 'undefined') return;
		const onKey = (e: KeyboardEvent) => {
			// A modal is the only keyboard target while it is up.
			if (isModalOpen()) return;
			const t = e.target as HTMLElement | null;
			const inField =
				t &&
				(t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || (t as HTMLElement).isContentEditable);
			const isCmdK = (e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K');
			if (isCmdK) {
				e.preventDefault();
				topbarInputEl?.focus();
				topbarInputEl?.select();
				dropdownOpen = true;
				return;
			}
			if (e.key === '/' && !inField) {
				e.preventDefault();
				topbarInputEl?.focus();
				topbarInputEl?.select();
				dropdownOpen = true;
			} else if (e.key === 'Escape' && document.activeElement === topbarInputEl) {
				topbarInputEl?.blur();
				dropdownOpen = false;
			}
		};
		window.addEventListener('keydown', onKey);
		return () => window.removeEventListener('keydown', onKey);
	});

	function onInput() {
		selectedIdx = -1;
		liveSearch.schedule(topbarQuery.trim());
	}

	async function onInputFocus() {
		if (blurDismiss) {
			clearTimeout(blurDismiss);
			blurDismiss = null;
		}
		dropdownOpen = true;
		// Re-pull config so the next dropdown filter sees the current
		// default Sub/Dub. The Settings page mutates its page-local
		// config but doesn't push it back here, so without
		// this refresh the dropdown filters with whatever mode was set
		// when the layout first mounted. Bounded work: fires once per
		// focus, not per keystroke.
		config = await freshConfigOrLast(config);
	}

	function onInputBlur() {
		// Defer dismissal so a click on a dropdown row registers before
		// the dropdown unmounts. 160ms is comfortably more than the
		// time between mousedown → click in modern browsers.
		blurDismiss = setTimeout(() => {
			dropdownOpen = false;
			selectedIdx = -1;
		}, 160);
	}

	function onInputKey(e: KeyboardEvent) {
		const items = liveResults ?? [];
		if (e.key === 'ArrowDown' && items.length > 0) {
			e.preventDefault();
			selectedIdx = cycleSelectedIdx(selectedIdx, 1, items.length);
		} else if (e.key === 'ArrowUp' && items.length > 0) {
			e.preventDefault();
			selectedIdx = cycleSelectedIdx(selectedIdx, -1, items.length);
		} else if (e.key === 'Enter' && selectedIdx >= 0 && items[selectedIdx]) {
			e.preventDefault();
			navigateToHit(items[selectedIdx]);
		}
	}

	function navigateToHit(hit: KitsuAnimeRef) {
		dropdownOpen = false;
		liveSearch.close();
		void goto(resolve('/anime/[id]', { id: hit.id }));
	}

	function navigateToSearch(q: string) {
		const target = new URL(resolve('/search'), window.location.origin);
		target.searchParams.set('q', q);
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		void goto(target);
		dropdownOpen = false;
		liveSearch.close();
	}

	// Double-click-to-maximize on the frameless titlebar is handled by the
	// browser/compositor, not by us: `-webkit-app-region: drag` regions
	// swallow every DOM pointer event (Electron docs; electron/electron#1354),
	// so a renderer dblclick listener never fires. Chromium's own native layer
	// detects the caption double-click and asks the compositor to maximize
	// (works on GNOME/KDE/X11). The window-control buttons are the portable
	// path everywhere. We deliberately wire nothing here.

	function onTopbarSubmit(e: SubmitEvent) {
		e.preventDefault();
		const items = liveResults ?? [];
		const action = decideEnterAction(selectedIdx, items.length, topbarQuery);
		if (action.type === 'navigate-to-hit') {
			navigateToHit(items[action.idx]);
		} else if (action.type === 'submit-query') {
			const q = topbarQuery.trim();
			persistRecents(q);
			navigateToSearch(q);
		}
		// 'noop' — empty input + no selection.
	}

	function onRecentClick(q: string) {
		topbarQuery = q;
		persistRecents(q);
		navigateToSearch(q);
	}

	function hitPoster(hit: KitsuAnimeRef): string | null {
		// `original` last — backend's eager-warm caches bytes under a
		// canonical hash so signed-URL staleness no longer breaks
		// rendering. See PosterCard for the chain rationale.
		const url =
			hit.poster_image?.small ?? hit.poster_image?.medium ?? hit.poster_image?.original ?? null;
		return imageProxyUrl(url);
	}
	// A show no source has leads its line with "No video"
	// ($lib/search/no-video).
	function hitMeta(hit: KitsuAnimeRef, marked: boolean): string {
		const year = hit.start_date ? hit.start_date.slice(0, 4) : null;
		return liveHitLine(marked, m.search_card_no_video(), year, subtypeLabel(hit.subtype)).join(
			' · '
		);
	}
</script>

<svelte:head>
	<link rel="icon" type="image/svg+xml" href="/favicon.svg" />
</svelte:head>

<div class="shell">
	<aside class="rail" aria-label={m.app_nav_primary_aria_label()}>
		<a class="brand" href={resolve('/')} aria-label={m.app_home_link_title()}>
			<svg
				class="brand-mark"
				viewBox="0 0 32 32"
				width="40"
				height="40"
				fill="none"
				aria-hidden="true"
			>
				<!-- Filled brand-color tile reads as a logo, not another
					     hairline nav item. Inner perforation pattern in the
					     ink keeps the filmstrip motif visible. -->
				<rect x="2" y="2" width="28" height="28" rx="6" fill="var(--brand)" />
				<rect x="6" y="6" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="6" y="11" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="6" y="16" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="6" y="21" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="23.5" y="6" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="23.5" y="11" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="23.5" y="16" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
				<rect x="23.5" y="21" width="2.5" height="2.5" rx="0.5" fill="var(--brand-ink)" />
			</svg>
			<span class="brand-word" aria-hidden="true">
				<span class="brand-word-italic">ani</span><span class="brand-word-dot">·</span><span
					class="brand-word-italic">gui</span
				>
			</span>
		</a>

		<nav class="nav">
			<ul>
				<li>
					<a
						href={resolve('/')}
						class="nav-link"
						class:active={isHome}
						aria-current={isHome ? 'page' : undefined}
					>
						<span class="nav-mark"><Icon name="home" size={20} /></span>
						<span class="nav-label">{m.app_home_link_label()}</span>
					</a>
				</li>
				<li>
					<a
						href={resolve('/search')}
						class="nav-link"
						class:active={isSearch}
						aria-current={isSearch ? 'page' : undefined}
					>
						<span class="nav-mark"><Icon name="search" size={20} /></span>
						<span class="nav-label">{m.app_search_link_label()}</span>
					</a>
				</li>
				<li>
					<a
						href={resolve('/account')}
						class="nav-link"
						class:active={isAccount}
						aria-current={isAccount ? 'page' : undefined}
					>
						<span class="nav-mark"><Icon name="account" size={20} /></span>
						<span class="nav-label">{m.app_account_link_label()}</span>
					</a>
				</li>
				<li>
					<a
						href={resolve('/settings')}
						class="nav-link"
						class:active={isSettings}
						aria-current={isSettings ? 'page' : undefined}
					>
						<span class="nav-mark"><Icon name="settings" size={20} /></span>
						<span class="nav-label">{m.app_settings_link_label()}</span>
					</a>
				</li>
				<li class="small">
					<a
						href={resolve('/diagnostics')}
						class="nav-link"
						class:active={isDiagnostics}
						aria-current={isDiagnostics ? 'page' : undefined}
					>
						<span class="nav-mark"><Icon name="debug" size={18} /></span>
						<span class="nav-label">{m.app_debug_link_label()}</span>
					</a>
				</li>
			</ul>
		</nav>

		<!-- The version chip doubles as the entry point to /about. Pairing
		     "what version am I on" with "what is this app" matches OS
		     conventions (About Firefox / About macOS) and keeps the rail
		     from growing a fifth nav item. -->
		<a
			class="rail-foot"
			class:active={isAbout}
			href={resolve('/about')}
			aria-label={m.app_about_link_aria()}
			aria-current={isAbout ? 'page' : undefined}
			title={m.app_about_link_title()}
		>
			<span class="rail-foot-key">v</span>
			<span class="rail-foot-val">{appVersionLabel}</span>
		</a>
	</aside>

	<div class="main-area">
		<!-- The player's captions menu caps its height at this bar's
		     bottom edge, found by its class (routes/play/[id]/+page.svelte,
		     fitCcMenu): renaming this class means renaming that lookup. -->
		<!-- When the row runs short of room it gives way in a set order
		     until the show's title in the trail has its minimum, and last
		     the trail moves to a row of its own ($lib/topbar/fold). -->
		<header class="topbar" use:foldRow={{ minRem: TITLE_MIN_REM, page: trailPath }}>
			<!-- The bar's width, as the fold reads it: spans the bar, and is
			     no taller than nothing, so the fold never resizes it. -->
			<span class="topbar-measure" aria-hidden="true"></span>
			{#if canGoBack}
				<Breadcrumb
					segments={withSearchOrigin($breadcrumb, navOrigin, routeId)}
					back={searchOrigin(navOrigin)}
				/>
			{/if}
			<form
				class="topbar-search"
				class:topbar-search-filled={topbarQuery.trim().length > 0}
				class:topbar-search-reading={liveBusy}
				onsubmit={onTopbarSubmit}
				role="search"
			>
				<span class="topbar-search-icon" aria-hidden="true">
					<Icon name="search" size={20} />
				</span>
				<!-- The field, over the placeholder's words drawn nowhere: the
				     pill is never narrower than they are, whatever the field
				     holds. -->
				<span class="topbar-search-field">
					<span class="topbar-search-sizer" aria-hidden="true">{searchPlaceholder}</span>
					<input
						bind:this={topbarInputEl}
						bind:value={topbarQuery}
						type="search"
						autocomplete="off"
						spellcheck="false"
						placeholder={searchPlaceholder}
						aria-label={m.app_search_aria_label()}
						oninput={onInput}
						onfocus={onInputFocus}
						onblur={onInputBlur}
						onkeydown={onInputKey}
					/>
				</span>
				<span class="topbar-search-hint" aria-hidden="true">
					{#if liveBusy}
						<span class="topbar-search-busy">…</span>
					{:else}
						<kbd>/</kbd>
					{/if}
				</span>
				<!-- Submit on Enter; the explicit button is sr-only for a11y.
				     Out of the Tab order: a stop the eye cannot see, whose
				     focus showed no ring in a forced-colours theme. Enter in
				     the field submits the form. -->
				<button
					type="submit"
					class="sr-only"
					tabindex="-1"
					disabled={topbarQuery.trim().length === 0}
				>
					{m.app_search_submit_button()}
				</button>

				{#if shouldRenderDropdown({ dropdownOpen, liveResults, liveError, queryTrimmed: topbarQuery.trim(), recentsCount: recentSearches.length }, { liveMinChars: LIVE_MIN_CHARS })}
					<div
						class="topbar-dropdown"
						role="listbox"
						aria-label={m.app_search_dropdown_aria_label()}
					>
						{#if liveResults && liveResults.length > 0}
							{#each liveResults as hit, i (hit.id)}
								{@const poster = hitPoster(hit)}
								<a
									class="topbar-hit"
									class:selected={i === selectedIdx}
									class:topbar-hit-no-video={noVideo($liveVerdicts, hit)}
									data-verdict={verdictAttr($liveVerdicts, hit.id)}
									href={resolve('/anime/[id]', { id: hit.id })}
									role="option"
									aria-selected={i === selectedIdx}
									onmousedown={(e) => {
										// mousedown fires before blur, so this handler
										// runs while the dropdown is still open.
										e.preventDefault();
										navigateToHit(hit);
									}}
								>
									<span class="topbar-hit-poster">
										{#if poster}
											<img src={poster} alt="" loading="lazy" decoding="async" />
										{/if}
									</span>
									<span class="topbar-hit-text">
										<span class="topbar-hit-title">{hit.canonical_title}</span>
										<span class="topbar-hit-meta">{hitMeta(hit, noVideo($liveVerdicts, hit))}</span>
									</span>
								</a>
							{/each}
						{:else if liveError}
							<p class="topbar-dropdown-empty">{m.app_search_error_kitsu()}</p>
						{:else if liveResults?.length === 0 && topbarQuery.trim().length >= LIVE_MIN_CHARS}
							<p class="topbar-dropdown-empty">{m.app_search_error_no_matches()}</p>
						{:else if !topbarQuery.trim() && recentSearches.length > 0}
							<p class="topbar-dropdown-section">{m.app_search_recent_section_title()}</p>
							{#each recentSearches as q (q)}
								<button
									type="button"
									class="topbar-recent"
									onmousedown={(e) => {
										e.preventDefault();
										onRecentClick(q);
									}}
								>
									<span aria-hidden="true">↩</span>
									<span>{q}</span>
								</button>
							{/each}
						{/if}
					</div>
				{/if}
			</form>
			<UpdateBadge />
			<DownloadDock />
			<AccountChip />
			<WindowControls />
		</header>
		<main class="content">
			{@render children()}
		</main>
	</div>
</div>

{#if config?.download_bottom_bar_enabled !== false}
	<DownloadBar />
{/if}

<!--
  ToastHost — bottom-right anchored notification stack. Lifts above
  the DownloadBar when downloads are in flight (computeToastBottomOffset
  derives the inset). Mounted after DownloadBar so the dock sits
  underneath in DOM order; z-index gives the toast top stacking too
  (50 vs 40).
-->
<!-- Feature tips after an update: one spotlight at a time, over the
     page and under the app's own dialogs. -->
<OnboardHost />
<ToastHost downloadBarEnabled={config?.download_bottom_bar_enabled !== false} />

<!-- UpdateDialog — opens when the user clicks the UpdateBadge in
     the topbar. Lives here at the layout root so the modal sits
     above any route content. -->
<UpdateDialog currentVersion={appVersion} />

<!--
  Layout-level modal for blocking download failures (today: ffmpeg
  missing on Windows). Lives here, not in the dock, because the
  point is to be impossible to miss — the dock's bare "!" tooltip
  was ignorable. Reuses ErrorOverlay (same component the play page
  uses) so the failure surface is consistent across the app.
  External link goes through Electron's setWindowOpenHandler →
  shell.openExternal because <a target=_blank> is intercepted there.
-->
{#if downloadFailureStore.current?.kind === 'ffmpeg_missing'}
	{@const ffmpegCopy = selectFfmpegMissingCopy(
		typeof window === 'undefined' ? null : window.aniGui?.platform
	)}
	{@const ffmpegBody =
		ffmpegCopy.bodyKey === 'win32'
			? m.download_error_ffmpeg_missing_body_win32()
			: ffmpegCopy.bodyKey === 'darwin'
				? m.download_error_ffmpeg_missing_body_darwin()
				: m.download_error_ffmpeg_missing_body_linux()}
	<ErrorOverlay
		headline={m.download_error_ffmpeg_missing_headline()}
		body={ffmpegBody}
		actionLabel={ffmpegCopy.showAction ? m.download_error_ffmpeg_missing_action_label() : undefined}
		actionHref={ffmpegCopy.showAction ? 'https://ffmpeg.org/download.html' : undefined}
		onDismiss={() => downloadFailureStore.dismiss()}
	/>
{/if}

<style>
	.shell {
		display: grid;
		grid-template-columns: var(--rail-width) 1fr;
		min-block-size: 100dvh;
		/* Approximate topbar block size — exposed so route hero/banner
		   blocks can pull up under it (margin-block-start: calc(-1 *
		   var(--topbar-h))) for the bleed-through effect. Shorter than
		   .topbar itself, which measures about 5.25rem (padding-block +
		   control row); the page's scroll padding (tokens.css) clears
		   the measured height. Taller by the trail's own row when the
		   bar draws two (`--topbar-row-two`, below). */
		--topbar-h: calc(4.5rem + var(--topbar-row-two, 0rem));
	}
	@media (max-inline-size: 720px) {
		.shell {
			grid-template-columns: 1fr;
		}
	}

	/* The right column hosts the topbar above the routed content.
	   Flex column so the topbar sits at the top of the area and the
	   <main> fills below; the topbar's own sticky positioning keeps
	   it pinned against the viewport on scroll. */
	.main-area {
		display: flex;
		flex-direction: column;
		min-inline-size: 0; /* prevent overflow from blowing out the grid */
		/* Extra inline gutter on both sides so the main column
		   doesn't feel glued to the rail on the left or the
		   window edge on the right. Stacks on top of each route's
		   own padding-inline. Banners (Home's .hero, the hero band's
		   .hero-frame on the show and franchise pages, .masthead)
		   escape this gutter via negative margins so they stay
		   full-bleed. */
		padding-inline: var(--space-7);
	}
	@media (max-inline-size: 720px) {
		/* Narrow shell collapses the rail to a horizontal bar at the
		   top — drop the gutter so content uses every horizontal pixel. */
		.main-area {
			padding-inline: 0;
		}
	}

	.rail {
		grid-row: 1;
		position: sticky;
		inset-block-start: 0;
		block-size: 100dvh;
		display: flex;
		flex-direction: column;
		align-items: stretch;
		padding-block: var(--space-5) var(--space-4);
		/* No right-edge rule — the banner bleeds across this seam,
		   and the rule visually capped the bleed at the rail edge. */
		/* Glassy translucent like the topbar — banners escape behind
		   the rail (hero margin-inline-start: calc(-1 * (rail+gutter)))
		   and the backdrop-filter frosts whatever shows through. */
		background: color-mix(in oklab, var(--ink-000) 65%, transparent);
		backdrop-filter: blur(16px) saturate(1.3);
		-webkit-backdrop-filter: blur(16px) saturate(1.3);
		z-index: 20;
	}
	@media (max-inline-size: 720px) {
		.rail {
			position: relative;
			block-size: auto;
			flex-direction: row;
			align-items: center;
			padding: var(--space-3) var(--space-4);
			border-inline-end: 0;
			border-block-end: 1px solid var(--ink-200);
			gap: var(--space-4);
		}
	}

	/* — Brand mark in rail. */
	.brand {
		display: grid;
		justify-items: center;
		gap: var(--space-2);
		/* The same room around the mark and its name above and below, for
		   the focus ring that is drawn inside this box; the margins keep
		   the mark where it was and the gap under the name as it was. */
		padding-block: var(--space-2);
		margin-block: calc(-1 * var(--space-2)) calc(2 * var(--space-5) - var(--space-2));
		/* No divider line — the gap below already separates the
		   brand mark from the home icon, and a hard rule fought
		   the hero/banner bleed-through. */
	}
	@media (max-inline-size: 720px) {
		.brand {
			padding: 0;
			margin: 0;
			border: 0;
			grid-auto-flow: column;
			align-items: center;
			gap: var(--space-3);
		}
	}
	.brand-mark {
		display: block;
		/* Bumped from 2.5rem (40px) to 2.75rem (44px) so the icon
		   reads as a real identity mark rather than a debug badge.
		   Drop-shadow gives it weight against the dark rail. */
		inline-size: 2.75rem;
		block-size: 2.75rem;
		filter: drop-shadow(0 4px 10px rgb(0 0 0 / 0.45));
		transition: transform var(--dur-med) var(--ease-out-elastic);
	}
	.brand:hover .brand-mark {
		transform: scale(1.05);
	}
	/* Drop the browser default focus ring (the chunky blue outline
	   visible on first paint when Chromium auto-focuses the first
	   tabbable element). Keyboard users get the ring the rail's links
	   show, drawn inside the mark's box: the rail starts at the window's
	   edge, which cut the side off a ring drawn outside it. */
	.brand:focus {
		outline: none;
	}
	.brand:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
		border-radius: var(--radius-control);
	}
	.brand-word {
		display: inline-flex;
		align-items: baseline;
		gap: 1px;
		font-family: var(--font-display);
		/* Bumped 14px → 16px (type-body) and lifted to bone-100 so
		   the wordmark feels like a real identity instead of a
		   subscript. The italic-display voice is preserved per the
		   typography rules (italic only for show titles + brand). */
		font-size: var(--type-body);
		font-weight: 500;
		letter-spacing: 0.02em;
		color: var(--bone-100);
	}
	.brand-word-italic {
		font-style: italic;
	}
	.brand-word-dot {
		font-family: var(--font-mono);
		font-style: normal;
		/* Brand-tinted middot ties the wordmark to the icon
		   colourway (the icon's mark fill is var(--brand)). */
		color: var(--brand);
		font-weight: 600;
		margin-inline: 1px;
	}

	/* — Nav. */
	.nav {
		flex: 1;
	}
	.nav ul {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: var(--space-2);
	}
	@media (max-inline-size: 720px) {
		.nav ul {
			flex-direction: row;
			gap: var(--space-3);
			flex-wrap: wrap;
		}
	}
	/* The small rail link steps down to the faintest text tier rather
	   than fading with opacity: bone-300 at 0.6 read 3.8:1, short of
	   WCAG AA for its label. */
	.nav li.small .nav-link {
		color: var(--bone-400);
	}
	.nav li.small .nav-link:hover,
	.nav li.small .nav-link.active {
		color: var(--bone-100);
	}

	.nav-link {
		position: relative;
		isolation: isolate;
		display: grid;
		justify-items: center;
		gap: var(--space-2);
		padding-block: var(--space-3);
		padding-inline: var(--space-2);
		color: var(--bone-300);
		border-radius: var(--radius-control);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	@media (max-inline-size: 720px) {
		.nav-link {
			grid-auto-flow: column;
			align-items: center;
			padding-block: var(--space-2);
		}
	}
	/* A short window: a label on two lines (CONFIGU-/RAÇÕES) makes its
	   link a line taller, and at the smallest window the app opens
	   (600px) two of them pushed the version chip out of the rail. The
	   links give back a little of their padding there. A media query
	   has no logical height feature, hence max-height. */
	@media (max-height: 680px) {
		.nav-link {
			padding-block: var(--space-2);
		}
	}
	/* Inside the link's box: the rail starts at the window's edge. The
	   active link's rule steps inside the ring rather than over it. */
	.nav-link:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
	}
	.nav-link.active:focus-visible::before,
	.rail-foot.active:focus-visible::before {
		inset-inline-start: 4px;
	}
	.nav-link:hover {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--bone-100) 4%, transparent);
	}
	.nav-link.active {
		color: var(--bone-100);
		/* Bumped from 10% brand → 16% so the active item has a clear
		   wash, not a hairline tint. Combined with the 3px left rule
		   below + the brand bloom (::after) the "you-are-here" cue
		   is unambiguous at a glance. */
		background: color-mix(in oklab, var(--brand) 16%, transparent);
	}
	.nav-link.active::before {
		/* 3px brand rule on the inline-start edge marks the active
		   item. Was 2px and read as a hairline; bumped so the cue
		   is unmistakable at a glance. */
		content: '';
		position: absolute;
		inset-block: var(--space-2);
		inset-inline-start: 0;
		inline-size: 3px;
		background: var(--brand);
		border-radius: 0 2px 2px 0;
		z-index: 1;
	}
	.nav-link.active .nav-mark {
		/* Icon picks up a brand tint on active — same colour as the
		   left rule, so the whole row reads as a single brand cue
		   rather than three separate styled bits. */
		color: color-mix(in oklab, var(--brand) 80%, var(--bone-100));
	}
	@media (max-inline-size: 720px) {
		.nav-link.active::before {
			inset-block-end: 0;
			inset-block-start: auto;
			inset-inline: var(--space-2);
			inline-size: auto;
			block-size: 2px;
		}
	}

	/* Brand-tinted LED bloom centered behind the icon. Same idea as the
	   home hero glass button: a soft radial glow that pulses up on
	   hover (and stays lit on the active item). The rail itself is
	   opaque, so there's no glass blur — just the bloom. */
	.nav-link::after {
		content: '';
		position: absolute;
		inset: 10% 15%;
		background: radial-gradient(
			ellipse 70% 70% at 50% 50%,
			var(--brand) 0%,
			color-mix(in oklab, var(--brand) 50%, transparent) 35%,
			transparent 72%
		);
		opacity: 0;
		filter: blur(10px);
		transform: scale(0.7);
		transition:
			opacity var(--dur-med) var(--ease-out-soft),
			transform var(--dur-med) var(--ease-out-elastic);
		z-index: -1;
		pointer-events: none;
	}
	.nav-link:hover::after {
		opacity: 0.9;
		transform: scale(1.05);
	}
	.nav-link.active::after {
		/* Active item bloom — bumped from 0.7 → 0.85 so the brand
		   glow behind the icon reads decisively. Still under 1 so
		   the 3px left rule + 16% bg wash remain the primary cue. */
		opacity: 0.85;
		transform: scale(1);
	}
	@media (prefers-reduced-motion: reduce) {
		.nav-link::after {
			transform: none;
		}
		.nav-link:hover::after,
		.nav-link.active::after {
			transform: none;
		}
	}

	.nav-mark {
		position: relative;
		z-index: 1;
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: inherit;
		line-height: 0;
	}
	/* A label wider than the 88px rail breaks where its message puts a
	   soft hyphen (CONFIGU-/RAÇÕES), its lines centred under the icon. */
	.nav-label {
		position: relative;
		z-index: 1;
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		text-align: center;
	}

	.rail-foot {
		position: relative;
		display: grid;
		justify-items: center;
		gap: 2px;
		padding: var(--space-2);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		color: var(--bone-400);
		text-transform: uppercase;
		/* Keep the version on one line — the `-dev` suffix on dev builds
		   is long enough to wrap at the hyphen otherwise ("0.9.0-/dev").
		   The value span drops the eyebrow tracking so it actually fits
		   the 88px rail; see `.rail-foot-val`. */
		white-space: nowrap;
		text-decoration: none;
		border-radius: var(--radius-card, 4px);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.rail-foot:hover {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--bone-100) 4%, transparent);
	}
	/* The app's ring, inside the link's box: the rail starts at the
	   window's edge. */
	.rail-foot:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
	}
	.rail-foot.active {
		color: var(--bone-100);
		background: color-mix(in oklab, var(--brand) 16%, transparent);
	}
	.rail-foot.active::before {
		content: '';
		position: absolute;
		inset-block: var(--space-2);
		inset-inline-start: 0;
		inline-size: 3px;
		background: var(--brand);
		border-radius: 0 2px 2px 0;
		z-index: 1;
	}
	.rail-foot.active .rail-foot-val {
		color: var(--bone-100);
	}
	/* Match the nav-link's brand-tinted LED bloom so the version chip
	   feels like one of the primary rail entries on hover/active,
	   not an oddly-quiet outlier. Same geometry + transitions as
	   .nav-link::after — just sized to the chip rather than the
	   icon-sized cell. */
	.rail-foot::after {
		content: '';
		position: absolute;
		inset: 10% 15%;
		background: radial-gradient(
			ellipse 70% 70% at 50% 50%,
			var(--brand) 0%,
			color-mix(in oklab, var(--brand) 50%, transparent) 35%,
			transparent 72%
		);
		opacity: 0;
		filter: blur(10px);
		transform: scale(0.7);
		transition:
			opacity var(--dur-med) var(--ease-out-soft),
			transform var(--dur-med) var(--ease-out-elastic);
		z-index: -1;
		pointer-events: none;
	}
	.rail-foot:hover::after {
		opacity: 0.9;
		transform: scale(1.05);
	}
	.rail-foot.active::after {
		opacity: 0.85;
		transform: scale(1);
	}
	@media (prefers-reduced-motion: reduce) {
		.rail-foot::after {
			transform: none;
		}
		.rail-foot:hover::after,
		.rail-foot.active::after {
			transform: none;
		}
	}
	@media (max-inline-size: 720px) {
		.rail-foot {
			margin-inline-start: auto;
			grid-auto-flow: column;
			gap: var(--space-1);
		}
		.rail-foot.active::before {
			inset-block-end: 0;
			inset-block-start: auto;
			inset-inline: var(--space-2);
			inline-size: auto;
			block-size: 2px;
		}
		.nav-link.active:focus-visible::before,
		.rail-foot.active:focus-visible::before {
			inset-inline-start: var(--space-2);
			inset-block-end: 4px;
		}
	}
	.rail-foot-val {
		font-variant-numeric: tabular-nums lining-nums;
		color: var(--bone-300);
		/* The 0.12em eyebrow tracking is for the single-char `v` key; on
		   a 9–10 char version like "0.9.0-dev" it adds ~13px and shoves
		   the string past the 88px rail. Dropped, the string keeps the
		   link's own size, the scale's smallest, and clears the rail's
		   edges: ten characters are 72px of its 88. */
		letter-spacing: 0;
	}

	.content {
		min-inline-size: 0; /* prevent grid from blowing wide on long titles */
	}

	/* — Global topbar. Sticky against the viewport, glassy-translucent
	     so it reads as an overlay rather than a solid header.
	     Escapes .main-area's `padding-inline: var(--space-7)` via a
	     negative margin so the bar reaches the rail's right edge on
	     the left and the window's right edge on the right —
	     otherwise it floats with empty bands of background on both
	     sides. Internal `--space-8` padding keeps the breadcrumb and
	     search from hugging the new edges. */
	.topbar {
		position: sticky;
		inset-block-start: 0;
		z-index: 15;
		display: flex;
		align-items: center;
		gap: var(--space-5);
		margin-inline: calc(-1 * var(--space-7));
		inline-size: calc(100% + 2 * var(--space-7));
		/* Block padding bumped from --space-3 (12px) to --space-4
		   (16px) so the bar reads as a proper chrome row, not a
		   thin strip. */
		padding: var(--space-4) var(--space-8);
		background: color-mix(in oklab, var(--ink-000) 65%, transparent);
		backdrop-filter: blur(16px) saturate(1.3);
		-webkit-backdrop-filter: blur(16px) saturate(1.3);
		border-block-end: 1px solid color-mix(in oklab, var(--ink-200) 80%, transparent);
		/* The topbar doubles as the window's drag handle now that the
		   shell is frameless. Interactive descendants opt back out below
		   (the `:global` reaches into child components like AccountChip and
		   WindowControls whose markup is scoped elsewhere). */
		-webkit-app-region: drag;
		app-region: drag;
	}
	.topbar :global(:is(button, a, input, select, textarea, [role='search'])) {
		-webkit-app-region: no-drag;
		app-region: no-drag;
	}
	/* Only the trail gives way by shrinking, by its title. Every other
	   item holds its width, or gives it up in its turn of the fold
	   ($lib/topbar/fold): a share of a shrink would take room outside
	   that order, from an item the fold does not count as giving way. */
	.topbar > :global(:not(.crumbs)) {
		flex-shrink: 0;
	}
	/* The bar's width, as the fold reads it (`foldRow`). */
	.topbar-measure {
		position: absolute;
		inset-block-start: 0;
		inset-inline: 0;
		block-size: 0;
		pointer-events: none;
	}

	/* — How the row gives way, one step at a time ($lib/topbar/fold).
	     The fold writes the steps it took on the bar as `data-fold`.
	     First the gaps between the items narrow. */
	:global(.topbar[data-fold~='gap']) {
		gap: var(--space-3);
	}
	/* Then the search's key hint goes, and the pill gives the row the
	   room the hint took: the field inside keeps its width. */
	:global(.topbar[data-fold~='hint']) .topbar-search {
		flex-basis: calc(var(--search-basis) - var(--search-hint-room));
	}
	:global(.topbar[data-fold~='hint']) .topbar-search-hint {
		display: none;
	}
	/* The hint's place also said the results were being read ("…"):
	   with the hint gone, the icon says it, in the glyph's place. */
	:global(.topbar[data-fold~='hint']) .topbar-search-reading .topbar-search-icon {
		position: relative;
	}
	:global(.topbar[data-fold~='hint']) .topbar-search-reading .topbar-search-icon > :global(*) {
		visibility: hidden;
	}
	:global(.topbar[data-fold~='hint']) .topbar-search-reading .topbar-search-icon::after {
		content: '…';
		position: absolute;
		inset: 0;
		display: grid;
		place-items: center;
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--bone-200);
	}
	/* (Then the account's chip shows its picture alone: AccountChip.)
	   Last the trail moves to a row of its own, under the rest. It is
	   still first in the bar, as it is read and as Tab walks it: only
	   where it is drawn moves. The window's buttons stay in the first
	   row, at the window's top corner: the bar's top padding moves onto
	   the first row's items as their margin, so the buttons, which have
	   none, reach the top edge, and reach past the row's foot as far as
	   they do on one row. */
	:global(.topbar[data-fold~='tworows']) {
		flex-wrap: wrap;
		row-gap: var(--space-2);
		padding-block-start: 0;
	}
	:global(.topbar[data-fold~='tworows'] > :not(.crumbs, .winctl, .topbar-measure)) {
		margin-block-start: var(--space-4);
	}
	:global(.topbar[data-fold~='tworows'] > .winctl) {
		margin-block: 0 calc(-1 * var(--space-4));
	}
	/* On a row without the trail, the pill takes the room the trail
	   left, from the bar's leading edge, where the trail under it
	   starts: the first row reads as the bar with the trail lifted out,
	   not a bar with a hole where it was. The trail's text is not in
	   that row, so a page landing still leaves the pill where it
	   stood. */
	:global(.topbar[data-fold~='tworows']) .topbar-search {
		flex-grow: 1;
	}
	:global(.topbar[data-fold~='tworows'] > .crumbs) {
		order: 10;
		flex: 1 0 100%;
		margin-block-end: calc(-1 * var(--space-2));
	}
	/* What is laid out under the bar, and the page's scroll padding,
	   follow its height: the second row adds the row gap and the
	   trail's height, less the trail's pull back into the padding
	   (tests/acceptance/topbar-title-room, and measured in the packaged
	   app by electron/e2e/topbar-crowded.spec.ts). Written from the
	   settled fold alone (`data-rows`), not from the steps the fold
	   tries on the way. */
	:global(html:has(.topbar[data-rows='2'])) {
		--topbar-row-two: 2.4rem;
	}
	@media (max-inline-size: 720px) {
		/* Narrow shell: .main-area drops its inline gutter, so the
		   topbar's escape calc collapses to zero — but keep an
		   explicit reset to avoid surprising overflow at boundary
		   widths. Inner pad shrinks to space-4 so the search input
		   keeps room. */
		.topbar {
			margin-inline: 0;
			inline-size: 100%;
			padding-inline: var(--space-4);
		}
	}

	/* Persistent search input. Pill-rounded to match /search, pushed
	   toward the trailing edge so the breadcrumb stays anchored at the
	   leading edge.
	   Its width follows the window and the fold's steps, and never the
	   trail's text: 22rem, the room the focused pill always had; in a
	   window under 66rem, what is left past 44rem (16rem at the
	   smallest the app opens); and from 90rem of window it grows with
	   the window, to 32rem at 100rem, the search being the topbar's
	   primary action. When the fold takes the key hint, the pill gives
	   the row the hint's room, and on a row without the trail it takes
	   that row's room (both below). Idle, focused or holding a query it
	   is as wide, and when a page's read lands and names the show in
	   the trail, the pill stays where it stood. It sized itself from
	   the trail before (`flex: 1 0 0`), and narrowed by the title's
	   length as the title arrived, by as much as 200px at the smallest
	   window.
	   Where the row runs short, the fold makes the room
	   ($lib/topbar/fold), and the title keeps its minimum whatever the
	   pill holds. It is never narrower than its placeholder's words
	   (`.topbar-search-sizer`), so a placeholder longer than the room in
	   a wider face is whole: there the pill is as wide as its words. */
	.topbar-search {
		--search-basis: min(calc(100vw - 44rem), clamp(22rem, calc(100vw - 68rem), 32rem));
		/* The key hint and the gap before it, which the fold gives the
		   row when it takes the hint away. */
		--search-hint-room: calc(1.5rem + var(--space-3));
		position: relative; /* dropdown anchors absolute to this */
		display: flex;
		align-items: center;
		gap: var(--space-3);
		flex: 0 0 var(--search-basis);
		margin-inline-start: auto;
		/* Pill thickens (--space-2 → --space-3 vertical, --space-4
		   → --space-5 horizontal) to host the new 16px body-sans
		   input without feeling cramped. */
		padding: var(--space-3) var(--space-5);
		border: 1px solid color-mix(in oklab, var(--bone-100) 22%, transparent);
		border-radius: var(--radius-pill);
		background: color-mix(in oklab, var(--ink-050) 70%, transparent);
		transition:
			border-color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-fast) var(--ease-out-soft);
	}
	.topbar-search:focus-within {
		border-color: var(--bone-200);
		background: color-mix(in oklab, var(--ink-050) 90%, transparent);
	}
	/* The app's ring on the pill while its field has focus: the field
	   turns its own off (below). */
	.topbar-search:has(input:focus-visible) {
		box-shadow: var(--ring);
	}
	.topbar-search-filled {
		border-color: color-mix(in oklab, var(--bone-200) 70%, var(--ink-300));
	}
	.topbar-search-icon {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		color: var(--bone-300);
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.topbar-search:focus-within .topbar-search-icon {
		color: var(--bone-100);
	}
	/* The field and, under it in the same cell, its placeholder's words
	   drawn nowhere: the cell is never narrower than the words, and so
	   neither is the pill, while the field takes the cell's width
	   whatever it holds. */
	.topbar-search-field {
		display: grid;
		flex: 1 1 0;
	}
	.topbar-search-field > * {
		grid-area: 1 / 1;
	}
	/* No height, and never drawn, but as wide as its words: it does not
	   clip them (a box that clips counts for no width at all in the
	   cell's least width). */
	.topbar-search-sizer {
		block-size: 0;
		visibility: hidden;
		white-space: nowrap;
		pointer-events: none;
		/* The placeholder's own face, size, weight and spacing. */
		font-family: var(--font-body);
		font-size: var(--type-body);
		font-weight: 400;
		letter-spacing: inherit;
	}
	.topbar-search input {
		inline-size: 100%;
		min-inline-size: 0;
		/* A query wider than the field ends in an ellipsis once the
		   field is left. */
		text-overflow: ellipsis;
		padding: 0;
		background: transparent;
		border: 0;
		outline: none;
		/* `appearance: none` strips the UA styling on `<input type="search">`,
		   which on Chromium otherwise paints an inset focus rectangle that
		   our outer wrapper's box-shadow ring already covers. */
		appearance: none;
		-webkit-appearance: none;
		-moz-appearance: none;
		box-shadow: none;
		/* Body sans / 16px / 500 weight — was mono / 14px which read
		   as a debug field. Search is the topbar's primary action;
		   the input should feel like a real query box. */
		font-family: var(--font-body);
		font-size: var(--type-body);
		font-weight: 500;
		color: var(--bone-100);
	}
	.topbar-search input:focus,
	.topbar-search input:focus-visible {
		outline: none;
		box-shadow: none;
	}
	/* Webkit/Chromium type="search" pseudo-elements that can render
	   their own visuals on focus — kill all of them. */
	.topbar-search input::-webkit-search-decoration,
	.topbar-search input::-webkit-search-results-button,
	.topbar-search input::-webkit-search-results-decoration {
		display: none;
	}
	.topbar-search input::placeholder {
		/* The call-to-action ("Search anime…") at the bumped 16px
		   size. Bone-100 at 55% clears WCAG AA (4.5:1) on every ink
		   surface; tests/lint/text-contrast.test.ts holds it there. */
		color: color-mix(in oklab, var(--bone-100) 55%, transparent);
		font-weight: 400;
	}
	.topbar-search input::-webkit-search-cancel-button {
		appearance: none;
	}
	.topbar-search-hint {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		min-inline-size: 1.5rem;
	}
	.topbar-search-hint kbd {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		color: var(--bone-300);
		padding: 0 var(--space-2);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-control);
	}
	.topbar-search:focus-within .topbar-search-hint kbd {
		opacity: 0;
	}
	.sr-only {
		position: absolute;
		inline-size: 1px;
		block-size: 1px;
		padding: 0;
		margin: -1px;
		overflow: hidden;
		clip: rect(0, 0, 0, 0);
		white-space: nowrap;
		border: 0;
	}

	/* Live-results / recent-searches dropdown. Sits below the topbar
	   pill; opaque enough to read against busy hero backgrounds. */
	.topbar-dropdown {
		position: absolute;
		inset-block-start: calc(100% + var(--space-2));
		inset-inline: 0;
		z-index: 16;
		padding: var(--space-2);
		background: color-mix(in oklab, var(--ink-050) 96%, transparent);
		border: 1px solid var(--ink-300);
		border-radius: var(--radius-card);
		box-shadow: 0 18px 36px -12px rgb(0 0 0 / 0.6);
		max-block-size: 60vh;
		overflow-y: auto;
	}
	.topbar-search-busy {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--bone-200);
	}
	.topbar-hit {
		display: grid;
		grid-template-columns: 2.5rem 1fr;
		gap: var(--space-3);
		padding: var(--space-2);
		align-items: center;
		color: var(--bone-100);
		border-radius: calc(var(--radius-card) - 2px);
		text-decoration: none;
	}
	.topbar-hit.selected,
	.topbar-hit:hover {
		background: color-mix(in oklab, var(--accent) 14%, var(--ink-100));
	}
	.topbar-hit-poster {
		display: block;
		inline-size: 2.5rem;
		block-size: 3.5rem;
		overflow: hidden;
		border-radius: 4px;
		background: var(--ink-100);
	}
	.topbar-hit-poster img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.topbar-hit-text {
		display: grid;
		gap: 2px;
		min-inline-size: 0;
	}
	.topbar-hit-title {
		font-family: var(--font-body);
		font-weight: 500;
		font-size: 0.9375rem;
		line-height: 1.2;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.topbar-hit-meta {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	/* A show no source has, as the search page draws it: the poster
	   steps back to a little over a third, most of its colour gone, and
	   the title a tier down. It still opens its page. */
	.topbar-hit-no-video .topbar-hit-poster img {
		opacity: 0.38;
		filter: saturate(0.25);
	}
	.topbar-hit-no-video .topbar-hit-title {
		color: var(--bone-300);
	}
	.topbar-dropdown-empty {
		margin: 0;
		padding: var(--space-3);
		font-family: var(--font-body);
		font-size: 0.875rem;
		color: var(--bone-300);
		text-align: center;
	}
	.topbar-dropdown-section {
		margin: 0;
		padding: var(--space-2) var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-400);
	}
	.topbar-recent {
		display: flex;
		align-items: center;
		gap: var(--space-3);
		inline-size: 100%;
		padding: var(--space-2) var(--space-3);
		text-align: start;
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--bone-200);
		border-radius: calc(var(--radius-card) - 2px);
		cursor: pointer;
	}
	.topbar-recent:hover {
		background: var(--ink-100);
		color: var(--bone-100);
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.nav-link.active::before,
		.rail-foot.active::before {
			forced-color-adjust: none;
			background: Highlight;
		}
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.topbar-hit.selected,
		.topbar-hit.selected * {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
		}
	}
</style>
