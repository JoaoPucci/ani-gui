<!--
  Settings — editorial register, sectioned. Loads via settingsGet on mount,
  saves each change through the settings' write chain, one write at a
  time, each its changes over the settings as then stored; a typed
  value's write waits 300 ms after the last keystroke, or goes as the
  page closes ($lib/settings/typed-write). The oxblood "Clear history"
  and "Clear image cache" buttons are the page's destructive actions.
-->
<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { beginVisit } from '$lib/navigation/visit';
	import { resolve } from '$app/paths';
	import {
		appInfo,
		externalPlayerCommandAfterKindChange,
		externalPlayerStandard,
		historyClear,
		imageCacheClear,
		settingsGet,
		type AppInfo,
		type Config,
		type ExternalPlayerKind
	} from '$lib/api';
	import { m } from '$lib/paraglide/messages';
	import { externalOpenLabel } from '$lib/play/external-label';
	import {
		failed,
		landed,
		saveFailed,
		type ErrorAction,
		type ErrorBlock
	} from '$lib/settings/error-block';
	import { describeError } from '$lib/play/error-copy';
	import { describeSettingsFailure } from '$lib/settings/failure-copy';
	import { createKindChange } from '$lib/settings/kind-change';
	import {
		createStandardLookup,
		standardHint,
		standardPlaceholder,
		type Found
	} from '$lib/settings/standard-program';
	import { DOWNLOAD_QUALITIES, downloadQuality } from '$lib/download/download-quality';
	import {
		getLocale as paraglideGetLocale,
		isLocale as paraglideIsLocale,
		setLocale as paraglideSetLocale
	} from '$lib/paraglide/runtime';
	import { applyLocale } from '$lib/settings/apply-locale';
	import { createLocalePicks } from '$lib/settings/locale-picks';
	import type { WatchOrder } from '$lib/api';
	import { flagOn } from '$lib/flags';
	import SourceList from '$lib/sources/SourceList.svelte';
	import { saveSourcesOff } from '$lib/settings/sources-off-save';
	import {
		READ_WAIT_MS,
		saveLanded,
		settingsWrites,
		within,
		writeSettings
	} from '$lib/settings/write-chain';
	import { createPageChanges } from '$lib/settings/page-changes';
	import { createTypedWrite } from '$lib/settings/typed-write';
	import { pendingWrites } from '$lib/settings/pending-writes';
	const WATCH_ORDERS: Array<{ key: WatchOrder; label: () => string }> = [
		{ key: 'linked', label: m.watchorder_setting_linked },
		{ key: 'released', label: m.watchorder_setting_released }
	];

	let cfg = $state<Config | null>(null);
	// The order setting as last read or saved: what the remembered
	// watch-order answers were read in.
	let savedOrder: string | null = null;
	// The order the choice shows: the backend reads any stored value but
	// `released` as linked and answers it so; a value it never sends
	// shows as linked too rather than as no choice at all.
	const shownOrder = $derived<WatchOrder>(cfg?.watch_order === 'released' ? 'released' : 'linked');
	let info = $state<AppInfo | null>(null);
	let loadError = $state<string | null>(null);
	// The error block: the last failure of a save or a clear, until its
	// own action lands ($lib/settings/error-block).
	let errorBlock = $state<ErrorBlock>(null);
	const errorHeadline: Record<ErrorAction, () => string> = {
		save: () => m.settings_error_save_headline(),
		save_sources: () => m.settings_error_save_headline(),
		save_kind: () => m.settings_error_save_headline(),
		clear_history: () => m.settings_clear_history_failed(),
		clear_images: () => m.settings_clear_images_failed()
	};
	let savedAt = $state<number | null>(null);
	let clearing = $state(false);
	let cleared = $state(false);
	let clearingImages = $state(false);
	let imagesCleared = $state(false);

	// The audio toggle's labels, called at render like the quality
	// labels below. Portuguese and Spanish spell the audio out, and
	// English and Russian show SUB and DUB.
	const AUDIO_LABELS: Record<string, () => string> = {
		sub: m.app_audio_sub,
		dub: m.app_audio_dub
	};

	// Each locale is named in its own language (an autonym), the same
	// in every UI locale, so these labels are not translated.
	const LOCALES: Array<{ key: string; label: string; available: boolean }> = [
		// i18n-ignore: autonym
		{ key: 'en', label: 'English', available: true },
		// i18n-ignore: autonym
		{ key: 'pt-BR', label: 'Português (Brasil)', available: true },
		// i18n-ignore: autonym
		{ key: 'es-419', label: 'Español (Latinoamérica)', available: true },
		{ key: 'ru', label: 'Русский', available: true }
	];

	// The page's reads, cancelled when it goes; nothing they answer
	// after reaches it ($lib/navigation/visit).
	const reads = beginVisit();
	onDestroy(reads.end);
	onMount(() => {
		// Read once the writes a page closed before left out have landed,
		// those it held back too (a switch press still queued, a type
		// change still asked about), so the page draws what they saved
		// and its saves carry it.
		void reads
			.keep(
				within(pendingWrites.flush(), READ_WAIT_MS).then(() =>
					settingsGet({ signal: reads.signal })
				)
			)
			.then((c) => {
				cfg = c;
				savedOrder = c.watch_order;
			})
			.catch((e) => (loadError = describeSettingsFailure(e)));
		void reads
			.keep(appInfo({ signal: reads.signal }))
			.then((i) => (info = i))
			.catch(() => {
				/* about section gracefully degrades if app info fails */
			});
	});

	// The settings this page changed and has not yet seen saved
	// ($lib/settings/page-changes). Every write goes in one chain with
	// every other of the run, each sending them over the settings as
	// stored at its turn ($lib/settings/write-chain).
	const pageChanges = createPageChanges();
	// The language the last save this page saw land left stored.
	let storedLocale: string | undefined;
	// The page has been left: a language pick settling later reloads
	// nothing ($lib/settings/locale-picks).
	let left = false;
	onDestroy(() => (left = true));
	// A save landed, whichever control made it ($lib/settings/write-chain).
	function saveDone(sent: Config, actions?: ErrorAction[]) {
		storedLocale = sent.locale;
		const next = saveLanded({ savedOrder, errorBlock, savedAt }, sent, Date.now(), actions);
		savedOrder = next.savedOrder;
		savedAt = next.savedAt;
		errorBlock = next.errorBlock;
	}
	// Send the page's changes, as the page holds them at the write's
	// turn, over the settings as the backend then holds them.
	async function send(actions?: ErrorAction[]) {
		// The changes the write carries: those made before it is built.
		let at = pageChanges.stamp();
		try {
			const sent = await writeSettings(
				(stored) => {
					if (!cfg) throw new Error('the settings were not read');
					at = pageChanges.stamp();
					return pageChanges.onto(stored, cfg);
				},
				{
					failed: () => pageChanges.failed(at),
					landed: (sent) => pageChanges.landed(sent, cfg ?? sent)
				}
			);
			saveDone(sent, actions);
			return true;
		} catch (e) {
			errorBlock = failed(errorBlock, 'save', describeSettingsFailure(e));
			return false;
		}
	}
	// The page holds `next`, and what differs from what it held is its
	// change ($lib/settings/page-changes).
	function change(next: Config) {
		if (cfg) pageChanges.mark(cfg, next);
		cfg = next;
	}
	function persist(next: Config, actions?: ErrorAction[]) {
		// A typed value's write still waiting is left to go: it sends
		// the page's changes as they stand when it fires, after this
		// one, so it saves the typed value even if this write fails,
		// along with the value this failed write left on the page.
		change(next);
		return send(actions);
	}
	// A typed value's write, 300 ms after the last keystroke, or as the
	// page closes ($lib/settings/typed-write). Either way it reads the
	// settings at its turn: a read inside the page's teardown can
	// answer a value from before a change Svelte has not flushed yet.
	// Sent as the page closes, a failure has no page left to be told on.
	const typedWrite = createTypedWrite(
		() => void send(),
		300,
		() => pendingWrites.report()
	);
	// While the page is open, a close of the window sends its typed
	// value first ($lib/settings/pending-writes).
	const releaseTyped = pendingWrites.hold(typedWrite);
	onDestroy(() => {
		typedWrite.close();
		releaseTyped();
		// A change whose save failed goes with the page, once the writes
		// already out have run (the typed value just sent among them, which
		// carries it, being built before any other page's next write). A
		// write the page leaves behind, a switch press or a type change
		// still held, then carries only what is still to be saved.
		void settingsWrites()(async () => pageChanges.close());
	});
	// The Streaming sources list, with the video sources' rollout switch
	// on ($lib/sources/SourceList.svelte). Its switches save the
	// settings with their switched-off list ($lib/settings/sources-off-save).
	const sourcesShown = flagOn('video_sources');
	const saveOff = (off: string[], told: boolean) =>
		saveSourcesOff(
			{
				read: () => cfg,
				write: (next) => (cfg = next),
				changes: pageChanges,
				save: writeSettings,
				// Carrying the page's settings, it stands for any save, and
				// for a failed save of the list only when pressed after it
				// was told ($lib/sources/switches).
				landed: (sent) => saveDone(sent, told ? ['save', 'save_sources'] : ['save'])
			},
			off
		);
	function persistDebounced(next: Config) {
		change(next); // optimistic
		typedWrite.typed();
	}

	function setMode(mode: 'sub' | 'dub') {
		if (!cfg) return;
		void persist({ ...cfg, mode });
	}
	function setDownloadQuality(q: string) {
		if (!cfg) return;
		void persist({ ...cfg, download_quality: q });
	}
	// The language in use is the page's again: the select shows it, and
	// no later save carries a pick not saved.
	const localePicks = createLocalePicks({
		changes: pageChanges,
		inUse: () => paraglideGetLocale(),
		stored: () => storedLocale,
		known: (l) => paraglideIsLocale(l),
		left: () => left,
		putBack: (locale) => {
			if (cfg) cfg = { ...cfg, locale };
			pageChanges.drop('locale');
		}
	});
	function setLocale(l: string) {
		if (!cfg) return;
		// Order (persist → runtime flip) is load-bearing for the
		// preload's "config wins" policy — see $lib/settings/apply-locale
		// and its tests for the why. paraglideSetLocale defaults to
		// `reload: true`, which is the only reliable way to re-render
		// every `m.foo()` call in the SPA.
		const pick = localePicks.begin();
		void applyLocale(l, cfg, {
			// Only the latest pick, once saved, reloads; one not saved is
			// put back, and the error block says why ($lib/settings/locale-picks).
			persist: (next) => pick.settle(persist(next)),
			current: pick.current,
			// The reload ends the page: what it holds back, and every write
			// out, lands first, within the same bound as a close's.
			drain: () => within(pendingWrites.flush(), READ_WAIT_MS),
			setRuntimeLocale: (next) => {
				try {
					paraglideSetLocale(next as Parameters<typeof paraglideSetLocale>[0]);
				} catch {
					/* unknown locale — fall through; the picker's `disabled`
					   guard should keep this branch unreachable. */
				}
			}
		}).catch(() => {
			/* not saved: the error block already says so */
		});
	}
	function setExternalPlayer(value: string) {
		if (!cfg) return;
		persistDebounced({ ...cfg, external_player: value });
	}
	const PLAYER_KINDS: Array<{ key: ExternalPlayerKind }> = [
		{ key: 'mpv' },
		{ key: 'vlc' },
		{ key: 'iina' },
		{ key: 'custom' }
	];
	// Where the type's standard program is installed here, asked once
	// per type, and the hint and placeholder that follow from it
	// ($lib/settings/standard-program.ts).
	let found = $state<Found | null>(null);
	const lookup = createStandardLookup(externalPlayerStandard, (answer) => (found = answer));
	const playerKind = $derived(cfg?.external_player_kind);
	$effect(() => lookup(playerKind));
	const hint = $derived(cfg ? standardHint(cfg.external_player_kind, found) : null);
	const PROGRAM_LABELS: Record<ExternalPlayerKind, () => string> = {
		mpv: m.settings_external_player_kind_mpv,
		vlc: m.settings_external_player_kind_vlc,
		iina: m.settings_external_player_kind_iina,
		custom: m.settings_external_player_kind_custom
	};
	// What the command becomes is the backend's to say
	// ($lib/settings/kind-change.ts).
	const changeKind = createKindChange(
		externalPlayerCommandAfterKindChange,
		() => cfg,
		(next) => persist(next, ['save', 'save_kind']).then(() => {}),
		(e) => (errorBlock = failed(errorBlock, 'save_kind', describeSettingsFailure(e))),
		() => pendingWrites.report()
	);
	// A close waits for a change still asked about or saving. Leaving
	// the page does not stop it, so it stays held until done.
	const releaseKind = pendingWrites.hold({
		waiting: changeKind.pending,
		close: changeKind.drained
	});
	onDestroy(() => void changeKind.drained().then(releaseKind));
	function setExternalPlayerKind(kind: ExternalPlayerKind) {
		void changeKind(kind);
	}
	function setExternalPlayerCustomArgs(value: string) {
		if (!cfg) return;
		persistDebounced({ ...cfg, external_player_custom_args: value });
	}
	async function browseExternalPlayer() {
		// Native file picker provided by the Electron preload (main.js
		// `ani-gui:pick-file`). Useful on Windows where mpv.exe is
		// often installed outside %PATH%, but also handy on Linux for
		// pointing at a specific build under /opt or /usr/local/bin.
		const picker = typeof window !== 'undefined' ? window.aniGui?.pickFile : null;
		if (!picker || !cfg) return;
		const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
		const filters = isWin
			? [
					{ name: m.settings_file_filter_executables(), extensions: ['exe'] },
					{ name: m.settings_file_filter_all_files(), extensions: ['*'] }
				]
			: [{ name: m.settings_file_filter_all_files(), extensions: ['*'] }];
		const picked = await picker({
			title: m.settings_field_external_player_browse_dialog_title(),
			defaultPath: cfg.external_player || undefined,
			filters
		});
		if (picked) {
			void persist({ ...cfg, external_player: picked });
		}
	}
	function setSyncplayBinary(value: string) {
		if (!cfg) return;
		persistDebounced({ ...cfg, syncplay_binary: value });
	}
	async function browseSyncplayBinary() {
		// Same Electron pick-file path as browseExternalPlayer; Syncplay
		// on Windows often sits in `C:\Program Files\Syncplay\` outside
		// %PATH%, and the macOS .app inner exec is awkward to type by
		// hand. Useful on Linux too for AppImage-based installs.
		const picker = typeof window !== 'undefined' ? window.aniGui?.pickFile : null;
		if (!picker || !cfg) return;
		const isWin = typeof navigator !== 'undefined' && /Win/i.test(navigator.platform);
		const filters = isWin
			? [
					{ name: m.settings_file_filter_executables(), extensions: ['exe'] },
					{ name: m.settings_file_filter_all_files(), extensions: ['*'] }
				]
			: [{ name: m.settings_file_filter_all_files(), extensions: ['*'] }];
		const picked = await picker({
			title: m.settings_field_syncplay_binary_browse_dialog_title(),
			defaultPath: cfg.syncplay_binary || undefined,
			filters
		});
		if (picked) {
			void persist({ ...cfg, syncplay_binary: picked });
		}
	}
	function setCacheCap(valueRaw: string) {
		if (!cfg) return;
		const n = Number.parseInt(valueRaw, 10);
		if (Number.isNaN(n) || n < 0) return;
		persistDebounced({ ...cfg, image_cache_cap_mb: n });
	}
	function setAutoPlayNext(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, auto_play_next: value });
	}
	function setWatchOrder(order: WatchOrder) {
		if (!cfg) return;
		void persist({ ...cfg, watch_order: order });
	}
	function setCacheResolutions(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, cache_resolutions: value });
	}
	function setDownloadBottomBar(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, download_bottom_bar_enabled: value });
	}
	function setAutoSkipOp(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, auto_skip_op: value });
	}
	function setAutoSkipEd(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, auto_skip_ed: value });
	}
	function setUseCustomPlayerControls(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, use_custom_player_controls: value });
	}
	function setUpdateIncludePrereleases(value: boolean) {
		if (!cfg) return;
		void persist({ ...cfg, update_include_prereleases: value });
	}

	async function clearHistory() {
		clearing = true;
		try {
			await historyClear();
			errorBlock = landed(errorBlock, 'clear_history');
			cleared = true;
			setTimeout(() => (cleared = false), 2400);
		} catch (e) {
			errorBlock = failed(errorBlock, 'clear_history', describeError(e));
		} finally {
			clearing = false;
		}
	}

	async function clearImages() {
		clearingImages = true;
		try {
			await imageCacheClear();
			errorBlock = landed(errorBlock, 'clear_images');
			imagesCleared = true;
			setTimeout(() => (imagesCleared = false), 2400);
		} catch (e) {
			errorBlock = failed(errorBlock, 'clear_images', describeError(e));
		} finally {
			clearingImages = false;
		}
	}

	// "Saved" affordance — fades after 1.6s.
	let showSaved = $state(false);
	$effect(() => {
		if (savedAt === null) return;
		showSaved = true;
		const t = setTimeout(() => (showSaved = false), 1600);
		return () => clearTimeout(t);
	});
</script>

<svelte:head>
	<title>{m.app_page_title_settings()}</title>
</svelte:head>

<main class="page">
	<header class="page-head">
		<p class="eyebrow">
			<span class="eyebrow-key">{m.settings_eyebrow_key()}</span>
			<span class="eyebrow-rule" aria-hidden="true"></span>
			<span class="eyebrow-value"
				>{m.settings_eyebrow_value_prefix()}<code>{m.settings_eyebrow_value_path()}</code></span
			>
			<!-- Saved indicator now lives inline with the eyebrow rather
			     than in a per-route topbar (the global topbar from
			     +layout.svelte already owns the back button). -->
			<!-- Never beside a failed save's error ($lib/settings/error-block). -->
			<span class="saved" class:visible={showSaved && !saveFailed(errorBlock)} aria-live="polite">
				<span class="saved-mark" aria-hidden="true">✓</span>
				<span>{m.settings_saved_label()}</span>
			</span>
		</p>
		<h1 class="page-title">{m.settings_title()}</h1>
	</header>

	{#if loadError}
		<div class="state state-error" role="alert">
			<p class="state-headline">{m.settings_error_headline()}</p>
			<p class="state-detail">{loadError}</p>
		</div>
	{:else if cfg === null}
		<p class="loading">{m.settings_loading()}</p>
	{:else}
		<!-- PLAYBACK -->
		<section class="section">
			<h2 class="section-eyebrow">
				<span>{m.settings_section_playback_title()}</span>
				<span class="section-eyebrow-faint">{m.settings_section_playback_hint()}</span>
			</h2>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_audio_key()}</span>
					<span class="field-hint"
						>{m.settings_field_audio_hint()} {m.settings_field_audio_default_hint()}</span
					>
				</div>
				<div class="seg" role="group" aria-label={m.settings_audio_group_aria_label()}>
					{#each ['sub', 'dub'] as mode (mode)}
						<button
							type="button"
							class="seg-btn"
							class:active={cfg.mode === mode}
							aria-pressed={cfg.mode === mode}
							onclick={() => setMode(mode as 'sub' | 'dub')}
						>
							{AUDIO_LABELS[mode]()}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_external_player_kind_key()}</span>
					<span class="field-hint">{m.settings_field_external_player_kind_hint()}</span>
				</div>
				<div
					class="seg seg-narrow"
					role="group"
					aria-label={m.settings_external_player_kind_aria_label()}
				>
					{#each PLAYER_KINDS as k (k.key)}
						<button
							type="button"
							class="seg-btn"
							class:active={cfg.external_player_kind === k.key}
							aria-pressed={cfg.external_player_kind === k.key}
							onclick={() => setExternalPlayerKind(k.key)}
						>
							{#if k.key === 'mpv'}{m.settings_external_player_kind_mpv()}{:else if k.key === 'vlc'}{m.settings_external_player_kind_vlc()}{:else if k.key === 'iina'}{m.settings_external_player_kind_iina()}{:else}{m.settings_external_player_kind_custom()}{/if}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_external_player_key()}</span>
					<span class="field-hint">
						{#if hint?.variant === 'unsupported'}
							{m.settings_field_external_player_hint_unsupported({
								button: externalOpenLabel(cfg.external_player_kind)
							})}
						{:else if hint?.variant === 'found'}
							{m.settings_field_external_player_hint_found({
								button: externalOpenLabel(cfg.external_player_kind),
								program: PROGRAM_LABELS[cfg.external_player_kind]()
							})}<code>{hint.path}</code>{m.settings_field_external_player_hint_suffix()}
						{:else if hint?.variant === 'missing'}
							{m.settings_field_external_player_hint_missing({
								button: externalOpenLabel(cfg.external_player_kind),
								program: PROGRAM_LABELS[cfg.external_player_kind]()
							})}
						{:else if hint?.variant === 'unknown'}
							{m.settings_field_external_player_hint_prefix({
								button: externalOpenLabel(cfg.external_player_kind)
							})}<code>{hint.program}</code>{m.settings_field_external_player_hint_suffix()}
						{:else}
							{m.settings_field_external_player_hint_custom({
								button: externalOpenLabel(cfg.external_player_kind)
							})}
						{/if}
					</span>
				</div>
				<div class="player-binary-row">
					<input
						class="text-input"
						type="text"
						value={cfg.external_player}
						oninput={(e) => setExternalPlayer((e.currentTarget as HTMLInputElement).value)}
						placeholder={standardPlaceholder(cfg.external_player_kind, found)}
						spellcheck="false"
						autocomplete="off"
						aria-label={m.settings_field_external_player_key()}
					/>
					<button
						type="button"
						class="seg-btn browse-btn"
						onclick={browseExternalPlayer}
						aria-label={m.settings_field_external_player_browse_aria_label()}
					>
						{m.settings_field_external_player_browse_button()}
					</button>
				</div>
			</div>

			{#if cfg.external_player_kind === 'custom'}
				<div class="field field-stack">
					<div class="field-label">
						<span class="field-key">{m.settings_field_external_player_custom_args_key()}</span>
						<span class="field-hint">
							{m.settings_field_external_player_custom_args_hint_prefix()}<code
								>{'{url}, {referer}, {title}, {subtitle}, {audio_language}'}</code
							>{m.settings_field_external_player_custom_args_hint_suffix()}<code
								>{'--no-config --referer={referer} {url}'}</code
							>
						</span>
					</div>
					<input
						class="text-input custom-args-input"
						type="text"
						value={cfg.external_player_custom_args}
						oninput={(e) =>
							setExternalPlayerCustomArgs((e.currentTarget as HTMLInputElement).value)}
						placeholder={'--no-config --referer={referer} {url}'}
						spellcheck="false"
						autocomplete="off"
						aria-label={m.settings_field_external_player_custom_args_aria_label()}
					/>
				</div>
			{/if}

			<!--
			  Syncplay binary path. Drives the play page's "Watch
			  together" hamburger entry. Separate from external_player
			  because Syncplay isn't a player kind — it's a wrapper
			  around the user's mpv that adds room sync. Same Browse
			  pattern as the external player binary input above.
			-->
			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_syncplay_binary_key()}</span>
					<span class="field-hint">
						{m.settings_field_syncplay_binary_hint_prefix()}<a
							href="https://syncplay.pl/download/"
							target="_blank"
							rel="noreferrer">syncplay.pl</a
						>{m.settings_field_syncplay_binary_hint_suffix()}
					</span>
				</div>
				<div class="player-binary-row">
					<input
						class="text-input"
						type="text"
						value={cfg.syncplay_binary}
						oninput={(e) => setSyncplayBinary((e.currentTarget as HTMLInputElement).value)}
						placeholder={m.settings_field_syncplay_binary_placeholder()}
						spellcheck="false"
						autocomplete="off"
						aria-label={m.settings_field_syncplay_binary_key()}
					/>
					<button
						type="button"
						class="seg-btn browse-btn"
						onclick={browseSyncplayBinary}
						aria-label={m.settings_field_syncplay_binary_browse_aria_label()}
					>
						{m.settings_field_external_player_browse_button()}
					</button>
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_auto_play_next_key()}</span>
					<span class="field-hint">{m.settings_field_auto_play_next_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.auto_play_next}
						onchange={(e) => setAutoPlayNext((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_auto_play_next_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.auto_play_next
							? m.settings_switch_state_on()
							: m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.watchorder_setting_key()}</span>
					<span class="field-hint">{m.watchorder_setting_hint()}</span>
				</div>
				<div class="seg" role="group" aria-label={m.watchorder_setting_aria()}>
					{#each WATCH_ORDERS as o (o.key)}
						<button
							type="button"
							class="seg-btn"
							class:active={shownOrder === o.key}
							aria-pressed={shownOrder === o.key}
							onclick={() => setWatchOrder(o.key)}
						>
							{o.label()}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_cache_resolutions_key()}</span>
					<span class="field-hint">{m.settings_field_cache_resolutions_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.cache_resolutions}
						onchange={(e) => setCacheResolutions((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_cache_resolutions_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.cache_resolutions
							? m.settings_switch_state_on()
							: m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_download_quality_key()}</span>
					<span class="field-hint">{m.settings_field_download_quality_hint()}</span>
				</div>
				<div
					class="seg seg-narrow"
					role="group"
					aria-label={m.settings_field_download_quality_key()}
				>
					{#each DOWNLOAD_QUALITIES as q (q.key)}
						<button
							type="button"
							class="seg-btn"
							class:active={downloadQuality(cfg) === q.key}
							aria-pressed={downloadQuality(cfg) === q.key}
							onclick={() => setDownloadQuality(q.key)}
						>
							{q.label()}
						</button>
					{/each}
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_download_bar_key()}</span>
					<span class="field-hint">{m.settings_field_download_bar_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.download_bottom_bar_enabled}
						onchange={(e) => setDownloadBottomBar((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_download_bar_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.download_bottom_bar_enabled
							? m.settings_switch_state_on()
							: m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_auto_skip_op_key()}</span>
					<span class="field-hint">{m.settings_field_auto_skip_op_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.auto_skip_op}
						onchange={(e) => setAutoSkipOp((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_auto_skip_op_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.auto_skip_op ? m.settings_switch_state_on() : m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_auto_skip_ed_key()}</span>
					<span class="field-hint">{m.settings_field_auto_skip_ed_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.auto_skip_ed}
						onchange={(e) => setAutoSkipEd((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_auto_skip_ed_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.auto_skip_ed ? m.settings_switch_state_on() : m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_custom_controls_key()}</span>
					<span class="field-hint">{m.settings_field_custom_controls_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.use_custom_player_controls}
						onchange={(e) =>
							setUseCustomPlayerControls((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_custom_controls_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.use_custom_player_controls
							? m.settings_switch_state_on()
							: m.settings_switch_state_off()}</span
					>
				</label>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_update_include_prereleases_key()}</span>
					<span class="field-hint">{m.settings_field_update_include_prereleases_hint()}</span>
				</div>
				<label class="switch">
					<input
						type="checkbox"
						checked={cfg.update_include_prereleases}
						onchange={(e) =>
							setUpdateIncludePrereleases((e.currentTarget as HTMLInputElement).checked)}
						aria-label={m.settings_update_include_prereleases_aria_label()}
					/>
					<span class="switch-track" aria-hidden="true">
						<span class="switch-thumb"></span>
					</span>
					<span class="switch-state"
						>{cfg.update_include_prereleases
							? m.settings_switch_state_on()
							: m.settings_switch_state_off()}</span
					>
				</label>
			</div>
		</section>

		{#if sourcesShown}
			<hr class="manga-rule" aria-hidden="true" />

			<!-- STREAMING SOURCES -->
			<SourceList
				storedOff={() => cfg?.sources_off ?? []}
				{saveOff}
				failed={(e) =>
					(errorBlock = failed(errorBlock, 'save_sources', describeSettingsFailure(e)))}
				signal={reads.signal}
			/>
		{/if}

		<hr class="manga-rule" aria-hidden="true" />

		<!-- LIBRARY -->
		<section class="section">
			<h2 class="section-eyebrow">
				<span>{m.settings_section_library_title()}</span>
				<span class="section-eyebrow-faint">{m.settings_section_library_hint()}</span>
			</h2>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_language_key()}</span>
					<span class="field-hint">{m.settings_field_language_hint()}</span>
				</div>
				<div class="select-wrap">
					<select
						class="select-input"
						value={cfg.locale}
						onchange={(e) => setLocale((e.currentTarget as HTMLSelectElement).value)}
						aria-label={m.settings_language_aria_label()}
					>
						{#each LOCALES as l (l.key)}
							<option value={l.key} disabled={!l.available}>
								{l.label}{l.available ? '' : m.settings_locale_unavailable_suffix()}
							</option>
						{/each}
					</select>
					<span class="select-caret" aria-hidden="true">▾</span>
				</div>
			</div>

			<div class="field">
				<div class="field-label">
					<span class="field-key">{m.settings_field_image_cache_cap_key()}</span>
					<span class="field-hint">{m.settings_field_image_cache_cap_hint()}</span>
				</div>
				<div class="number-wrap">
					<input
						class="text-input number-input"
						type="number"
						min="50"
						step="50"
						value={cfg.image_cache_cap_mb}
						oninput={(e) => setCacheCap((e.currentTarget as HTMLInputElement).value)}
						aria-label={m.settings_image_cache_cap_aria_label()}
					/>
					<span class="number-suffix" aria-hidden="true">{m.settings_image_cache_suffix()}</span>
				</div>
			</div>

			<div class="field field-stack">
				<div class="field-label">
					<span class="field-key">{m.settings_field_clear_images_key()}</span>
					<span class="field-hint">
						{m.settings_field_clear_images_hint_prefix()}<code
							>{m.settings_field_clear_images_hint_path()}</code
						>{m.settings_field_clear_images_hint_suffix()}
					</span>
				</div>
				<button type="button" class="btn-danger" onclick={clearImages} disabled={clearingImages}>
					<span aria-hidden="true">×</span>
					<span
						>{clearingImages
							? m.settings_clear_images_clearing()
							: imagesCleared
								? m.settings_clear_images_cleared()
								: m.settings_clear_images_button()}</span
					>
				</button>
			</div>

			<div class="field field-stack">
				<div class="field-label">
					<span class="field-key">{m.settings_field_history_key()}</span>
					<span class="field-hint">
						{m.settings_field_history_hint_path_prefix()}<code
							>{info?.history_path ?? '~/.local/state/ani-gui/history'}</code
						>{m.settings_field_history_hint_path_suffix()}
					</span>
				</div>
				<button type="button" class="btn-danger" onclick={clearHistory} disabled={clearing}>
					<span aria-hidden="true">×</span>
					<span
						>{clearing
							? m.settings_clear_history_clearing()
							: cleared
								? m.settings_clear_history_cleared()
								: m.settings_clear_history_button()}</span
					>
				</button>
			</div>
		</section>

		{#if errorBlock}
			<div class="state state-error" role="alert">
				<p class="state-headline">{errorHeadline[errorBlock.action]()}</p>
				<p class="state-detail">{errorBlock.detail}</p>
			</div>
		{/if}

		<hr class="manga-rule" aria-hidden="true" />

		<!-- ABOUT -->
		<section class="section about">
			<h2 class="section-eyebrow">
				<span>{m.settings_section_about_title()}</span>
				<span class="section-eyebrow-faint">{m.settings_section_about_hint()}</span>
			</h2>

			<dl class="about-list">
				<div class="about-row">
					<dt>{m.settings_about_version_label()}</dt>
					<dd class="mono">{info?.version ?? '—'}</dd>
				</div>
				<div class="about-row">
					<dt>{m.settings_about_license_label()}</dt>
					<dd>
						{m.settings_about_license_text()}
						<a class="inline-link" href={resolve('/diagnostics')}
							>{m.settings_about_diagnostics_link()}</a
						>
					</dd>
				</div>
				<div class="about-row">
					<dt>{m.settings_about_disclaimer_label()}</dt>
					<dd class="about-foot">
						{m.settings_about_disclaimer_text()}
					</dd>
				</div>
			</dl>
		</section>
	{/if}
</main>

<style>
	.saved {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-200);
		opacity: 0;
		transition: opacity var(--dur-med) var(--ease-out-soft);
	}
	.saved.visible {
		opacity: 1;
	}
	.saved-mark {
		display: inline-grid;
		place-items: center;
		inline-size: 1.1rem;
		block-size: 1.1rem;
		border: 1px solid var(--accent-jade);
		color: var(--accent-jade);
		border-radius: 999px;
		font-size: var(--type-micro);
	}

	.page {
		max-inline-size: 56rem;
		margin-inline: auto;
		padding: var(--space-7) var(--space-6) var(--space-8);
		/* Settings has no per-show context, but the global default
		   accent (--accent-ink) is a muted blue that read as a stray
		   default highlight on the segmented buttons. Pin the page's
		   accent to the brand persimmon so highlights match the
		   editorial register the rest of the app uses. */
		--accent: var(--accent-persimmon);
	}

	.page-head {
		margin-block-end: var(--space-7);
		padding-block-end: var(--space-5);
		border-block-end: 1px solid var(--ink-200);
		box-shadow: 0 5px 0 -4px var(--ink-200);
	}
	.eyebrow {
		margin: 0 0 var(--space-3);
	}
	.eyebrow-value code {
		font-size: inherit;
		color: var(--bone-200);
	}
	.page-title {
		margin: 0;
		font-family: var(--font-body);
		font-weight: 600;
		font-size: clamp(2rem, 4vw, var(--type-display-l));
		letter-spacing: -0.02em;
		color: var(--bone-100);
	}

	.section {
		display: grid;
		gap: var(--space-5);
		padding-block: var(--space-5) var(--space-6);
	}
	.section-eyebrow {
		margin: 0 0 var(--space-2);
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-3);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
		font-weight: 500;
	}
	.section-eyebrow-faint {
		color: var(--bone-400);
		text-transform: none;
		letter-spacing: var(--tracking-meta);
	}

	.field {
		display: grid;
		grid-template-columns: minmax(0, 1fr) auto;
		gap: var(--space-5);
		align-items: center;
		padding-block: var(--space-3);
		border-block-start: 1px solid var(--ink-200);
	}
	.field-stack {
		grid-template-columns: 1fr;
		justify-items: start;
	}
	@media (max-inline-size: 640px) {
		.field {
			grid-template-columns: 1fr;
			justify-items: start;
		}
	}
	.field-label {
		display: grid;
		gap: 2px;
	}
	.field-key {
		font-family: var(--font-body);
		font-weight: 500;
		font-size: var(--type-body);
		color: var(--bone-100);
	}
	.field-hint {
		font-family: var(--font-body);
		font-size: var(--type-meta);
		color: var(--bone-300);
		max-inline-size: 52ch;
	}
	.field-hint code {
		font-family: var(--font-mono);
		font-size: 0.95em;
		color: var(--bone-200);
	}

	/* Segmented control. */
	.seg {
		display: inline-flex;
		border: 1px solid var(--ink-300);
		border-radius: 2px;
		overflow: hidden;
	}
	.seg-btn {
		padding: var(--space-2) var(--space-4);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
		background: transparent;
		border: 0;
		border-inline-end: 1px solid var(--ink-300);
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.seg-btn:last-child {
		border-inline-end: 0;
	}
	/* Inside the button's box: a segmented control's track clips what
	   overflows it. The browse buttons share the class and ring the same
	   way. The chosen button, whose fill is the accent, rings the same:
	   the ring's dark band parts its blue from the fill. */
	.seg-btn:focus-visible {
		box-shadow: var(--ring-inset);
		/* A forced-colours theme's outline (tokens.css), inside too. */
		--ring-forced-offset: -4px;
	}
	.seg-btn:hover:not(.active) {
		color: var(--bone-100);
	}
	.seg-btn.active {
		background: var(--accent);
		color: var(--ink-000);
	}
	.seg-narrow .seg-btn {
		padding-inline: var(--space-3);
	}

	/* Text input. */
	.text-input {
		min-inline-size: 14rem;
		padding: var(--space-2) var(--space-3);
		background: var(--ink-050);
		border: 1px solid var(--ink-300);
		color: var(--bone-100);
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		border-radius: 2px;
		transition: border-color var(--dur-fast) var(--ease-out-soft);
	}
	.text-input:focus {
		outline: none;
		border-color: var(--bone-300);
	}
	.text-input::placeholder {
		color: var(--bone-400);
	}

	/* Binary command + Browse button row. The text input flexes to
	   fill available space; the Browse button is fixed-width and
	   never shrinks so it can't get clipped against the right edge of
	   the field's auto grid column. */
	.player-binary-row {
		display: flex;
		align-items: stretch;
		gap: var(--space-2);
		min-inline-size: 0;
	}
	.player-binary-row .text-input {
		flex: 1 1 auto;
		min-inline-size: 0;
	}
	/* The .seg-btn:last-child rule strips border-inline-end so the
	   segmented control reads as one bordered group. The browse
	   button isn't part of a group, so re-assert its own right
	   border with a parent-prefixed selector to win the cascade. */
	.player-binary-row .browse-btn {
		flex: 0 0 auto;
		border: 1px solid var(--ink-300);
		border-radius: 2px;
		padding-inline: var(--space-3);
		cursor: pointer;
	}
	.player-binary-row .browse-btn:hover {
		color: var(--bone-100);
	}
	/* Custom args template — full-width on its own row when visible. */
	.custom-args-input {
		min-inline-size: 28rem;
		inline-size: 100%;
	}

	/* Number + MB suffix. */
	.number-wrap {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
	}
	.number-input {
		inline-size: 7rem;
		min-inline-size: 0;
		text-align: end;
	}
	.number-suffix {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}

	/* Select. */
	.select-wrap {
		position: relative;
		display: inline-block;
	}
	.select-input {
		appearance: none;
		min-inline-size: 16rem;
		padding: var(--space-2) calc(var(--space-3) + 1.25rem) var(--space-2) var(--space-3);
		background: var(--ink-050);
		color: var(--bone-100);
		font-family: var(--font-body);
		font-size: var(--type-body);
		border: 1px solid var(--ink-300);
		border-radius: 2px;
	}
	.select-input:focus {
		outline: none;
		border-color: var(--bone-300);
	}
	.select-caret {
		position: absolute;
		inset-block: 0;
		inset-inline-end: var(--space-2);
		display: grid;
		place-items: center;
		font-family: var(--font-mono);
		color: var(--bone-300);
		pointer-events: none;
	}

	/* Danger button. */
	.btn-danger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding: var(--space-2) var(--space-4);
		color: var(--accent-oxblood);
		border: 1px solid var(--accent-oxblood);
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		transition:
			color var(--dur-fast) var(--ease-out-soft),
			background var(--dur-fast) var(--ease-out-soft);
	}
	.btn-danger:hover:not(:disabled) {
		background: var(--accent-oxblood);
		color: var(--ink-000);
	}
	.btn-danger:disabled {
		opacity: 0.6;
		cursor: progress;
	}

	.manga-rule {
		margin-block: var(--space-6);
		border: 0;
		block-size: 1px;
		background: var(--ink-200);
		box-shadow: 0 5px 0 -4px var(--ink-200);
	}

	.about {
		gap: var(--space-3);
	}
	.about-list {
		margin: 0;
		display: grid;
		gap: var(--space-3);
	}
	.about-row {
		display: grid;
		grid-template-columns: 8rem 1fr;
		gap: var(--space-4);
		padding-block: var(--space-2);
		border-block-start: 1px solid var(--ink-200);
	}
	@media (max-inline-size: 640px) {
		.about-row {
			grid-template-columns: 1fr;
		}
	}
	.about-row dt {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	.about-row dd {
		margin: 0;
		font-family: var(--font-body);
		font-size: var(--type-body);
		color: var(--bone-100);
	}
	.about-row dd.mono {
		font-family: var(--font-mono);
		font-variant-numeric: tabular-nums lining-nums;
		color: var(--bone-100);
	}
	.about-foot {
		color: var(--bone-300);
		font-size: var(--type-meta);
	}

	.inline-link {
		color: var(--bone-100);
		border-block-end: 1px solid var(--accent);
		padding-block-end: 1px;
		transition: color var(--dur-fast) var(--ease-out-soft);
	}
	.inline-link:hover {
		color: var(--accent);
	}

	.loading {
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--bone-300);
	}

	.state {
		margin-block-start: var(--space-5);
		padding: var(--space-5);
		border-inline-start: 2px solid var(--accent-oxblood);
	}
	.state-headline {
		margin: 0 0 var(--space-2);
		font-family: var(--font-body);
		font-weight: 600;
		font-size: var(--type-body-l);
		color: var(--bone-100);
	}
	.state-detail {
		margin: 0;
		font-family: var(--font-mono);
		font-size: var(--type-meta);
		color: var(--bone-300);
	}

	.switch {
		display: inline-flex;
		align-items: center;
		gap: var(--space-3);
		cursor: pointer;
		user-select: none;
	}
	.switch input {
		position: absolute;
		opacity: 0;
		pointer-events: none;
	}
	.switch-track {
		position: relative;
		display: inline-block;
		inline-size: 2.5rem;
		block-size: 1.375rem;
		background: var(--ink-200);
		border-radius: 999px;
		transition:
			background var(--dur-fast) var(--ease-out-soft),
			box-shadow var(--dur-fast) var(--ease-out-soft);
	}
	.switch-thumb {
		position: absolute;
		inset-block-start: 2px;
		inset-inline-start: 2px;
		inline-size: calc(1.375rem - 4px);
		block-size: calc(1.375rem - 4px);
		background: var(--bone-100);
		border-radius: 999px;
		transition: inset-inline-start var(--dur-fast) var(--ease-out-soft);
	}
	.switch input:checked + .switch-track {
		background: var(--accent);
	}
	.switch input:checked + .switch-track .switch-thumb {
		inset-inline-start: calc(2.5rem - (1.375rem - 4px) - 2px);
	}
	/* The field that takes focus is transparent: the track carries the
	   app's ring for it. */
	.switch input:focus-visible + .switch-track {
		box-shadow: var(--ring);
	}
	/* A forced-colours theme drops the track's shadow, and the field
	   that takes focus is transparent: the track draws an outline. A
	   checked track opts out of the theme (below), which would bring
	   the shadow back in the app's colours, so none is drawn. */
	@media (forced-colors: active) {
		.switch input:focus-visible + .switch-track {
			outline: var(--ring-forced, 2px solid CanvasText);
			outline-offset: var(--ring-forced-offset, 2px);
			box-shadow: none;
		}
	}
	.switch-state {
		font-family: var(--font-mono);
		font-size: var(--type-micro);
		letter-spacing: var(--tracking-micro);
		text-transform: uppercase;
		color: var(--bone-300);
	}
	/* A forced-colours theme (a Windows contrast theme) turns every
	   background into its canvas colour, so a state shown by a fill
	   would vanish: there the fill takes the theme's own colours. */
	@media (forced-colors: active) {
		.switch-track {
			border: 1px solid CanvasText;
		}
		.switch-thumb {
			forced-color-adjust: none;
			background: CanvasText;
		}
		.switch input:checked + .switch-track {
			forced-color-adjust: none;
			background: Highlight;
			border-color: Highlight;
		}
		.switch input:checked + .switch-track .switch-thumb {
			background: HighlightText;
		}
		/* Where it sat before, 1px inside the track's border. */
		.switch-thumb {
			inset-block-start: 1px;
			inset-inline-start: 1px;
		}
		.switch input:checked + .switch-track .switch-thumb {
			inset-inline-start: calc(2.5rem - (1.375rem - 4px) - 3px);
		}
		.seg-btn.active {
			forced-color-adjust: none;
			background: Highlight;
			color: HighlightText;
			border-color: Highlight;
		}
		/* Its keyboard ring is drawn in the app's colours, which the
		   opt-out would bring back; the theme's own outline shows
		   focus (tokens.css). */
		.seg-btn.active:focus-visible {
			box-shadow: none;
		}
	}
</style>
