/**
 * Marks the document once SvelteKit's router is listening for link
 * clicks: `data-router-ready` on `<html>`.
 *
 * The client starts its router only after a document's first
 * navigation has finished: its `start()` awaits that navigation, then
 * adds the click listener. A link clicked before then is the browser's
 * to follow, and it loads the page from scratch. So the end-to-end
 * suite waits for this mark before it lets a spec follow a link in a
 * document it has just loaded (electron/e2e/launch.ts), and nothing in
 * the app reads it.
 *
 * The first navigation's `afterNavigate` (type `enter`) runs at the
 * very end of that navigation. The router starts in the microtasks
 * after it, before any other task. A task queued here therefore runs
 * after the router has started, and the mark is set there rather than
 * at once, so it does not depend on there being no microtask between
 * the two.
 *
 * Later navigations stay in the same document, and the mark with it. A
 * document loaded from scratch starts without it.
 */
// electron/e2e/launch.ts waits for this name (ROUTER_READY_ATTRIBUTE
// there too): a rename goes in both, or every end-to-end test times out
// on the wait, and router-ready.spec.ts with them.
export const ROUTER_READY_ATTRIBUTE = 'data-router-ready';

export function markRouterReady(
	type: string,
	root: { setAttribute(name: string, value: string): void } | null = globalThis.document
		?.documentElement ?? null,
	later: (fn: () => void) => unknown = (fn) => setTimeout(fn, 0)
): void {
	if (type !== 'enter' || !root) return;
	later(() => root.setAttribute(ROUTER_READY_ATTRIBUTE, ''));
}
