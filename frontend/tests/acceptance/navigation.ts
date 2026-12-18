// A navigation starting, as SvelteKit reports one to a page, and where
// one lands (`landAt`, `openPlayerAt`, `landOnErrorAt`).
//
// Every scenario mocks `$app/navigation`, so `beforeNavigate` is a
// `vi.fn()` that records the callbacks the mounted pages registered.
// Calling them is what SvelteKit does the moment a navigation starts,
// before the page it leaves goes. A scenario clears the mock before it
// mounts, so only its own page hears the navigation.
//
// The navigation carries `from` and `to` as SvelteKit's does: `from`
// is the URL on screen, as the page-state stub holds it.

import { afterEach, vi } from 'vitest';
import { beforeNavigate } from '$app/navigation';
import { showPlayer } from '$lib/play/player-shown';
import { page, setPageError, setUrl } from './page-state.svelte';

function report(nav: unknown): void {
	for (const [callback] of vi.mocked(beforeNavigate).mock.calls) {
		(callback as (nav: unknown) => void)(nav);
	}
}

/** The viewer follows a link to another page. */
export function startNavigation(): void {
	const from = new URL(page.url.href);
	const to = new URL('/elsewhere', from);
	report({ from: { url: from }, to: { url: to }, type: 'link', willUnload: false, cancel() {} });
}

/** A navigation that only changes the query of the page on screen —
 *  the detail page's episode pager, the player's episode switch, or a
 *  link or goto to the URL already on screen. */
export function startQueryNavigation(query: Record<string, string> = {}): void {
	const from = new URL(page.url.href);
	const to = new URL(from.href);
	for (const [k, v] of Object.entries(query)) to.searchParams.set(k, v);
	report({ from: { url: from }, to: { url: to }, type: 'goto', willUnload: false, cancel() {} });
}

/** Forget the pages earlier scenarios mounted. */
export function forgetNavigationListeners(): void {
	vi.mocked(beforeNavigate).mockClear();
}

/** Point the page stub where a `goto` to `href` lands, as SvelteKit has
 *  by the time that `goto` resolves. */
export function landAt(href: string | URL): void {
	leaveStubPlayer();
	const next = new URL(String(href), page.url.href);
	setUrl(next.pathname, Object.fromEntries(next.searchParams));
}

/** The play page `openPlayerAt` stands in for, while it is on screen. */
let stubPlayer: (() => void) | null = null;

function leaveStubPlayer(): void {
	stubPlayer?.();
	stubPlayer = null;
}

// A scenario's stand-in play page goes with it, so the next scenario
// starts with none on screen.
afterEach(leaveStubPlayer);

/** Point the page stub where a `goto` to the player at `href` lands, with
 *  the play page on screen for its session, as it reports once it has
 *  rendered ($lib/play/player-shown). For a scenario whose page on
 *  screen is not the play page, which then stands in for it until the
 *  next navigation. */
export function openPlayerAt(href: string | URL): void {
	landAt(href);
	stubPlayer = showPlayer(page.url.searchParams.get('session') ?? '');
}

/** Point the page stub where a `goto` to `href` lands when the route
 *  there fails: SvelteKit renders its error page at that URL. */
export function landOnErrorAt(href: string | URL): void {
	landAt(href);
	setPageError({ message: 'Internal Error' });
}
