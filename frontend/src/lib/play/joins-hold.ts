/**
 * The joins the player's episode strip draws by
 * ($lib/availability/episode-joins). The strip follows the card that
 * stands for the episode playing, a joined file's first. While the
 * show's answer is asked again (another audio once the settings land)
 * the strip keeps the joins last answered for the show, so it does not
 * turn to the episode's own page and back. Only while that question is
 * out: an answer that fails leaves the row to the episode's own card.
 */

export class JoinsHold<T> {
	#seen: { show: string; offered: T } | null = null;

	/** The joins to draw for `show`: `offered` once answered, else, while
	 *  the show's answer is asked again (`asking`, read only then), the
	 *  ones last answered for the same show; else none. */
	offeredFor(show: string | null, offered: T | null, asking: () => boolean): T | null {
		const seen = this.#seen;
		const last = seen !== null && seen.show === show ? seen.offered : null;
		if (offered !== null && show !== null) this.#seen = { show, offered };
		return offered ?? (asking() ? last : null);
	}
}
