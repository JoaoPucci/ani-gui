/**
 * What "Switch to it now"'s step says about the show picked: where the
 * backend opens it ($lib/play/switch-show, `commands/switch_episode.rs`),
 * read once per pick as the step shows it.
 *
 * The latest pick's answer is the one held: an answer for an earlier
 * pick that lands later is dropped. A read that fails says nothing: the
 * switch asks again before it plays, and fails rather than take the
 * pick back.
 */

import type { SwitchEpisode } from '$lib/api';

export type SwitchOwn = { episode: string } | null | 'pending';

export class SwitchPreview {
	#ask: (pickId: string) => Promise<SwitchEpisode>;
	#asked = $state<string | null>(null);
	#answer = $state<{ pick: string; answer: SwitchEpisode } | null>(null);

	constructor(ask: (pickId: string) => Promise<SwitchEpisode>) {
		this.#ask = ask;
	}

	/** Read where a switch to `pickId` opens it, unless already asked. */
	ask(pickId: string): void {
		if (this.#asked === pickId) return;
		this.#asked = pickId;
		this.#answer = null;
		const settle = (answer: SwitchEpisode) => {
			if (this.#asked === pickId) this.#answer = { pick: pickId, answer };
		};
		this.#ask(pickId).then(
			settle,
			// A read that fails claims nothing: the switch asks again.
			() => undefined
		);
	}

	/** What the step says of `pickId`: its own episode, the card's line
	 *  (null), or nothing yet. */
	ownFor(pickId: string): SwitchOwn {
		const a = this.answerFor(pickId);
		if (a === 'pending') return 'pending';
		return a.episode === null ? null : { episode: String(a.episode) };
	}

	/** The backend's whole answer on `pickId`, or nothing yet. */
	answerFor(pickId: string): SwitchEpisode | 'pending' {
		const a = this.#answer;
		return a !== null && a.pick === pickId ? a.answer : 'pending';
	}
}
