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
 * once it answers, or fails. A failed answer leaves the last one drawn,
 * and an answer for a place older than the one drawn is kept but not
 * drawn.
 *
 * An answer is the backend's to the ask alone, so the answers a reader
 * gave are kept for it, and a page asking only what that reader has
 * answered before is answered at once, by any book: a page come back
 * to draws in its final look at once.
 */

import type { Steps, StepsAsk } from './steps';

type Reader = (asks: StepsAsk[]) => Promise<Steps[]>;

/** The answers each reader gave, by ask; the oldest leave first. */
const answered = new WeakMap<Reader, Map<string, Steps>>();
const KEPT = 500;

function keptBy(reader: Reader): Map<string, Steps> {
	let kept = answered.get(reader);
	if (!kept) answered.set(reader, (kept = new Map()));
	return kept;
}

function keep(kept: Map<string, Steps>, ask: StepsAsk, steps: Steps): void {
	const key = JSON.stringify(ask);
	kept.delete(key);
	kept.set(key, steps);
	if (kept.size > KEPT) kept.delete(kept.keys().next().value!);
}

export class StepsBook {
	#ask: Reader;
	#kept: Map<string, Steps>;
	#answer = $state<{ key: string; seq: number; steps: Record<string, Steps> } | null>(null);
	#wanted = $state('');
	// Each place the page held, numbered in order: an answer is drawn
	// only over one for an older place.
	#seq = 0;
	#asks: [string, StepsAsk][] = [];
	#out: Promise<void> | null = null;
	#failed = false;
	#waiters: (() => void)[] = [];

	constructor(ask: Reader) {
		this.#ask = ask;
		this.#kept = keptBy(ask);
	}

	/** What the page holds now: one ask per viewer, by key. */
	update(asks: Record<string, StepsAsk>): void {
		const entries = Object.entries(asks);
		const key = JSON.stringify(entries);
		if (key === this.#wanted) return;
		this.#wanted = key;
		const seq = ++this.#seq;
		this.#asks = entries;
		// Nobody to ask about is answered at once, asking nobody.
		if (entries.length === 0) {
			if (!this.#out) this.#answer = { key, seq, steps: {} };
			return;
		}
		// Asked and answered before: taken at once.
		const known = entries.map(([id, ask]) => [id, this.#kept.get(JSON.stringify(ask))] as const);
		if (known.every(([, steps]) => steps !== undefined)) {
			this.#answer = { key, seq, steps: Object.fromEntries(known) as Record<string, Steps> };
			this.#failed = false;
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
			const seq = this.#seq;
			const entries = this.#asks;
			const steps =
				entries.length === 0
					? []
					: await this.#ask(entries.map(([, ask]) => ask)).catch(() => null);
			const whole = steps !== null && steps.length === entries.length;
			if (whole) entries.forEach(([, ask], i) => keep(this.#kept, ask, steps[i]));
			// Answered at once meanwhile: this answer is for an older place.
			if (this.#answer?.key === this.#wanted) break;
			// The page moved on meanwhile: what it holds now is asked
			// for, whatever became of this ask.
			const current = key === this.#wanted;
			if (!whole) {
				if (current) {
					this.#failed = true;
					break;
				}
				continue;
			}
			this.#failed = false;
			// Taken at once meanwhile for a newer place, which is out:
			// drawn over by its own answer only.
			if (!current && (this.#answer?.seq ?? 0) > seq) continue;
			this.#answer = {
				key,
				seq: current ? this.#seq : seq,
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

	/** The steps a page draws for the viewer `id` whose place reads as
	 *  `ask` now: those its reader answered for that place before, else
	 *  the latest answer ({@link of}). The latest answer is read either
	 *  way, so a drawing follows every answer that lands even when its
	 *  place is read from what is not reactive, and one the reader gave
	 *  before is drawn in the same turn the place changes, before the
	 *  change reaches {@link update}. */
	draw(id: string, ask: StepsAsk): Steps | undefined {
		const latest = this.of(id);
		return this.#kept.get(JSON.stringify(ask)) ?? latest;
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
