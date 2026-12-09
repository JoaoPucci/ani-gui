<!--
  AccountChip — topbar chip showing the active tracker session.

  Renders only when at least one provider has a known identity
  (connected, expired, or error-with-account). Clicking opens an
  anchored popover with the provider name, username, optional
  warning ("Session expired"), and quick Manage / Disconnect
  actions. Popover patterns mirror DownloadDock so the topbar
  behaves consistently across docks.
-->
<script lang="ts">
	import { flushSync } from 'svelte';
	import { resolve } from '$app/paths';
	import { goto } from '$app/navigation';
	import Icon from './Icon.svelte';
	import { accountStore } from '$lib/account/store.svelte';
	import { firstUnfailed, noteImageFailed } from '$lib/images/failed-images';
	import { chipDescriptor, type ChipState } from '$lib/account/chip-descriptor';
	import { imageProxyUrl } from '$lib/api';
	import { clearPersistedAccount, dropListCache, dropProviderCache } from '$lib/account/api';
	import { disconnectAccount } from '$lib/account/connect-flow';
	import { createPopoverControls } from '$lib/account/popover-controls';
	import { handleChipDisconnect } from '$lib/account/chip-disconnect';
	import { toastStore } from '$lib/toasts/store.svelte';
	import { primaryAccountStore } from '$lib/account/primary-store.svelte';
	import { focusFirstItem, onMenuKey } from '$lib/menu/menu-dom';
	import { chipNameTooltip } from '$lib/account/chip-name-tooltip';
	import { m } from '$lib/paraglide/messages';

	// Chosen lead provider lives in a shared store seeded from
	// config.primary_account (layout + /account) so the chip updates
	// the instant the picker changes it. When set + still signed in it
	// wins; otherwise chipDescriptor falls back to AniList-first.
	const descriptor: ChipState = $derived(
		chipDescriptor(accountStore.byProvider, primaryAccountStore.value)
	);
	const visible = $derived(descriptor.kind === 'connected');
	// Route avatar fetches through `/api/image` so the
	// topbar uses the same cache + privacy boundary the rest of the app does.
	// Falls back to the account icon when imageProxyUrl returns null (no
	// avatar set, blob: URL, etc.), and when the avatar failed to load:
	// until the app next navigates to another page, when the chip asks
	// for it again.
	const avatar = $derived(
		descriptor.kind === 'connected' ? firstUnfailed([descriptor.avatarUrl]) : null
	);
	const proxiedAvatarUrl = $derived(imageProxyUrl(avatar));

	let open = $state(false);
	let trigger = $state<HTMLButtonElement | null>(null);

	const popoverControls = createPopoverControls({
		getTrigger: () => trigger,
		getPopoverId: () => 'account-chip-pop'
	});

	$effect(() => {
		if (!open) return;
		// Opened: focus goes to the first item, as the play page's menus do.
		focusFirstItem(document.getElementById('account-chip-pop'));
		return popoverControls.attach({ onClose: () => (open = false) });
	});
	// A chip that goes (signed out elsewhere) takes its menu with it,
	// and comes back closed.
	$effect(() => {
		if (!visible) open = false;
	});

	// The menu's keys ($lib/menu/menu-keys): arrows, Home and End move
	// between the items; Escape, Tab and Shift+Tab close it.
	function onMenuKeydown(e: KeyboardEvent) {
		onMenuKey(e, { anchor: trigger, close: () => flushSync(() => (open = false)) });
	}

	function providerLabel(provider: 'anilist' | 'mal' | 'inhouse'): string {
		if (provider === 'anilist') return m.account_provider_anilist();
		if (provider === 'mal') return m.account_provider_mal();
		return provider;
	}

	function warningLabel(warning: 'expired' | 'error' | null): string | null {
		if (warning === 'expired') return m.account_chip_warning_expired();
		if (warning === 'error') return m.account_chip_warning_error();
		return null;
	}

	async function onManage() {
		open = false;
		await goto(resolve('/account'));
	}

	async function onDisconnect() {
		if (descriptor.kind !== 'connected') return;
		const provider = descriptor.provider;
		const prev = accountStore.byProvider[provider];
		open = false;
		await handleChipDisconnect(
			provider,
			prev,
			{
				disconnectAccount,
				beginAccountChange: () => accountStore.beginAccountChange(provider),
				clearPersistedAccount,
				dropListCache,
				dropProviderCache
			},
			{
				setError: (p, msg) => accountStore.setError(p, msg),
				setDisconnected: (p) => accountStore.setDisconnected(p),
				pushToast: (t) => toastStore.push(t),
				unknownErrorMessage: () => m.account_connect_error_unknown(),
				tokenClearFailedMessage: () => m.account_disconnect_error_token_clear(),
				reread: (p) => accountStore.reread(p),
				stateOf: (p) => accountStore.byProvider[p],
				dismissToast: (id) => toastStore.dismiss(id)
			}
		);
	}
</script>

{#if visible && descriptor.kind === 'connected'}
	<div class="account-chip">
		<button
			bind:this={trigger}
			type="button"
			class="account-chip-trigger"
			class:warn={descriptor.warning !== null}
			aria-haspopup="menu"
			aria-expanded={open}
			aria-controls="account-chip-pop"
			aria-label={m.account_chip_aria_label({ username: descriptor.username })}
			use:chipNameTooltip={m.account_chip_aria_label({ username: descriptor.username })}
			onclick={() => (open = !open)}
		>
			<span class="account-chip-avatar" aria-hidden="true">
				{#if proxiedAvatarUrl}
					<img
						src={proxiedAvatarUrl}
						alt=""
						loading="lazy"
						decoding="async"
						onerror={() => avatar && noteImageFailed(avatar)}
					/>
				{:else}
					<Icon name="account" size={18} />
				{/if}
				{#if descriptor.warning !== null}
					<span class="account-chip-dot" data-kind={descriptor.warning}></span>
				{/if}
			</span>
			<span class="account-chip-name">{descriptor.username}</span>
		</button>

		{#if open}
			<div
				id="account-chip-pop"
				class="account-chip-pop"
				role="menu"
				aria-label={m.account_chip_pop_aria_label()}
				aria-describedby="account-chip-pop-header"
				tabindex="-1"
				onkeydown={onMenuKeydown}
			>
				<!-- Not a <header>: that would be a landmark inside the menu. -->
				<div id="account-chip-pop-header" class="account-chip-pop-header">
					<span class="account-chip-pop-provider">{providerLabel(descriptor.provider)}</span>
					<span class="account-chip-pop-username">{descriptor.username}</span>
					{#if warningLabel(descriptor.warning)}
						<span class="account-chip-pop-warning" data-kind={descriptor.warning}
							>{warningLabel(descriptor.warning)}</span
						>
					{/if}
				</div>
				<button type="button" class="account-chip-pop-action" role="menuitem" onclick={onManage}>
					{m.account_chip_pop_manage()}
				</button>
				<button
					type="button"
					class="account-chip-pop-action danger"
					role="menuitem"
					onclick={onDisconnect}
				>
					{m.account_chip_pop_disconnect()}
				</button>
			</div>
		{/if}
	</div>
{/if}

<style>
	.account-chip {
		position: relative;
		display: inline-flex;
		align-items: center;
	}
	.account-chip-trigger {
		display: inline-flex;
		align-items: center;
		gap: var(--space-2);
		padding-block: var(--space-2);
		padding-inline: var(--space-3);
		background: transparent;
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-pill, 999px);
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.account-chip-trigger:hover {
		background: var(--ink-100);
	}
	.account-chip-trigger.warn {
		border-color: var(--accent-ochre);
	}
	.account-chip-avatar {
		position: relative;
		inline-size: 28px;
		block-size: 28px;
		border-radius: 5px;
		overflow: hidden;
		background: var(--ink-200);
		display: inline-flex;
		align-items: center;
		justify-content: center;
		flex: 0 0 auto;
	}
	.account-chip-avatar img {
		inline-size: 100%;
		block-size: 100%;
		object-fit: cover;
	}
	.account-chip-dot {
		position: absolute;
		inset-block-end: 0;
		inset-inline-end: 0;
		inline-size: 8px;
		block-size: 8px;
		border-radius: 50%;
		border: 2px solid var(--ink-000);
	}
	.account-chip-dot[data-kind='expired'] {
		background: var(--accent-ochre);
	}
	.account-chip-dot[data-kind='error'] {
		background: var(--accent-oxblood);
	}
	.account-chip-name {
		font-size: 0.875rem;
		max-inline-size: 14ch;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}
	/* Where the top bar runs short of room for the show's title, the
	   chip gives up the account's name and keeps its picture
	   ($lib/topbar/fold, `chip`). The name stays the button's own, and
	   its tooltip (`chipNameTooltip`). Folded, the picture is the
	   button: larger, in a rounded square, without the pill around it.
	   A warning keeps the pill's edge: the edge is what says it from
	   across the bar. */
	:global(.topbar[data-fold~='chip']) .account-chip-name {
		display: none;
	}
	:global(.topbar[data-fold~='chip']) .account-chip-trigger {
		padding: 2px;
		border-radius: var(--radius-card);
	}
	:global(.topbar[data-fold~='chip']) .account-chip-trigger:not(.warn) {
		border-color: transparent;
	}
	:global(.topbar[data-fold~='chip']) .account-chip-avatar {
		inline-size: 2rem;
		block-size: 2rem;
		/* Concentric with the button's corner: inset by its padding and
		   its edge. */
		border-radius: calc(var(--radius-card) - 3px);
	}
	@media (max-width: 720px) {
		.account-chip-name {
			display: none;
		}
	}

	.account-chip-pop {
		position: absolute;
		inset-block-start: calc(100% + var(--space-2));
		inset-inline-end: 0;
		min-inline-size: 14rem;
		padding: var(--space-2);
		background: var(--ink-100);
		border: 1px solid var(--ink-200);
		border-radius: var(--radius-card, 12px);
		box-shadow: 0 14px 40px rgba(0, 0, 0, 0.45);
		z-index: 60;
	}
	.account-chip-pop-header {
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: var(--space-2);
		border-block-end: 1px solid var(--ink-200);
		margin-block-end: var(--space-1);
	}
	.account-chip-pop-provider {
		font-size: 0.75rem;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--bone-300);
	}
	.account-chip-pop-username {
		font-size: 0.95rem;
		font-weight: 600;
	}
	.account-chip-pop-warning {
		font-size: 0.75rem;
		margin-block-start: var(--space-1);
	}
	.account-chip-pop-warning[data-kind='expired'] {
		color: var(--accent-ochre);
	}
	.account-chip-pop-warning[data-kind='error'] {
		color: var(--accent-oxblood);
	}
	.account-chip-pop-action {
		display: block;
		inline-size: 100%;
		text-align: start;
		padding-block: var(--space-2);
		padding-inline: var(--space-2);
		background: transparent;
		border: 0;
		border-radius: var(--radius-control);
		color: inherit;
		font: inherit;
		cursor: pointer;
	}
	.account-chip-pop-action:hover {
		background: var(--ink-200);
	}
	.account-chip-pop-action.danger {
		color: var(--accent-oxblood);
	}
</style>
