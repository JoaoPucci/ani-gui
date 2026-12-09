/**
 * Where each viewer a page shows goes from where they stand, as the
 * backend answers it (`POST /api/availability/steps`,
 * `backend/src/offer/steps.rs`): Continue's episode, the steps either
 * side of the episode playing, and the range a download opens on.
 *
 * A page hands over what it holds, one ask per viewer under a key of
 * its own, each time any of it changes (`update`). It draws the latest
 * answer (`of`): nothing until the first arrives, and while an answer
 * for a changed place is out, the last one, so a label does not blink
 * whenever the history row is read again. An action waits for the
 * answer to what the page holds now (`when`), asking for it again when
 * the last one failed, and acts on nothing when that fails too. One
 * question is out at a time; places that change meanwhile are asked
 * once it answers. A failed answer leaves the last one drawn.
 */

import type { Steps, StepsAsk } from './steps';

export class StepsBook {
	#ask: (asks: StepsAsk[]) => Promise<Steps[]>;
	#answer = $state<{ key: string; steps: Record<string, Steps> } | null>(null);
	#wanted = $state('');
	#asks: [string, StepsAsk][] = [];
	#out: Promise<void> | null = null;
	#failed = false;
	#waiters: (() => void)[] = [];

	constructor(ask: (asks: StepsAsk[]) => Promise<Steps[]>) {
		this.#ask = ask;
	}

	/** What the page holds now: one ask per viewer, by key. */
	update(asks: Record<string, StepsAsk>): void {
		const entries = Object.entries(asks);
		const key = JSON.stringify(entries);
		if (key === this.#wanted) return;
		this.#wanted = key;
		this.#asks = entries;
		// Nobody to ask about is answered at once, asking nobody.
		if (entries.length === 0) {
			if (!this.#out) this.#answer = { key, steps: {} };
			return;
		}
		this.#start();
	}

	#start(): void {
		if (!this.#out && this.#answer?.key !== this.#wanted) this.#out = this.#send();
	}

	async #send(): Promise<void> {
		while (this.#answer?.key !== this.#wanted) {
			const key = this.#wanted;
			const entries = this.#asks;
			const steps =
				entries.length === 0
					? []
					: await this.#ask(entries.map(([, ask]) => ask)).catch(() => null);
			this.#failed = steps === null || steps.length !== entries.length;
			if (steps === null || this.#failed) break;
			this.#answer = {
				key,
				steps: Object.fromEntries(entries.map(([id], i) => [id, steps[i]]))
			};
		}
		this.#out = null;
		for (const done of this.#waiters.splice(0)) done();
	}

	/** The steps drawn for the viewer `id`: the latest answer's, which
	 *  may be for a place since changed. */
	of(id: string): Steps | undefined {
		return this.#answer?.steps[id];
	}

	/** Not yet. */
	draw(id: string, ask: StepsAsk): Steps | undefined {
		void [id, ask];
		return undefined;
	}

	/** The steps for the viewer `id` as the page holds it now, or
	 *  nothing while that answer is out or after it failed. */
	now(id: string): Steps | undefined {
		if (this.#answer?.key !== this.#wanted) return undefined;
		return this.#answer.steps[id];
	}

	/** Settles once no question is out, asking once more when the last
	 *  answer failed: `now` then answers for the page as it is, or,
	 *  when that failed too, with nothing. */
	settled(): Promise<void> {
		if (this.#failed) this.#start();
		if (!this.#out) return Promise.resolve();
		return new Promise((resolve) => this.#waiters.push(resolve));
	}

	/** The steps an action on the viewer `id` acts on: `now`, once
	 *  `settled`. */
	async when(id: string): Promise<Steps | undefined> {
		await this.settled();
		return this.now(id);
	}
}
