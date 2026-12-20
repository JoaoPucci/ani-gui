/**
 * A click that checks an episode again ($lib/detail/cap-gate-probe): a
 * tile the remembered count dims or a hole Play names on the show
 * page, a card or a step past the count on the player. The page is
 * held under its overlay while the check is out, and the check's
 * answer lets it go; the check settles its own throws, so this one
 * settles the page's.
 */
export interface RecheckDeps {
	/** Whether another long action holds the page. */
	isBusy(): boolean;
	/** Hold the page under the overlay, with the check's caption. */
	hold(): void;
	/** Send the check for `episode`. */
	request(episode: number): void;
	/** Let the page go: the overlay closes. */
	release(): void;
	/** Tell the viewer the episode could not be checked. */
	failed(): void;
}

/** Check `episode` again, unless another action holds the page.
 *  Started from a click nothing catches, so nothing escapes: when
 *  holding the page or sending the check throws, the page is let go
 *  of and the viewer told, and when whether the page is held cannot
 *  be read the viewer is told and nothing is let go of, since another
 *  action may hold it. Every throw is logged on one line. */
export function recheckEpisode(episode: number, deps: RecheckDeps): void {
	let busy: boolean;
	try {
		busy = deps.isBusy();
	} catch (thrown) {
		settle(thrown, [() => deps.failed()]);
		return;
	}
	if (busy) return;
	try {
		deps.hold();
		deps.request(episode);
	} catch (thrown) {
		settle(thrown, [() => deps.release(), () => deps.failed()]);
	}
}

/** Run each of `steps`, then log `thrown` with whatever they threw. */
function settle(thrown: unknown, steps: (() => void)[]): void {
	const also: unknown[] = [];
	for (const step of steps) {
		try {
			step();
		} catch (again) {
			also.push(again);
		}
	}
	console.error('recheck-episode: the episode could not be checked again', thrown, ...also);
}
