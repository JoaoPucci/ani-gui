/**
 * A click that checks an episode again ($lib/detail/cap-gate-probe): a
 * tile the remembered count dims, or a hole Play names. The page is
 * held under its overlay while the check is out, and the check's
 * answer lets it go.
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

/** Check `episode` again, unless another action holds the page. */
export function recheckEpisode(episode: number, deps: RecheckDeps): void {
	if (deps.isBusy()) return;
	deps.hold();
	deps.request(episode);
}
