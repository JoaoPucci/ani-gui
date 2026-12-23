/**
 * What a page's steps book ($lib/availability/steps-book) knows of the
 * changes to what the sources keep the backend said
 * ($lib/availability/steps-facts): whether the answer it draws was
 * asked before the latest, and so is not acted on; asking again when one
 * is heard; and telling a reader that read nothing meanwhile once the
 * new answer is drawn. Split from the book for the per-file complexity
 * bar.
 *
 * The answer drawn is handed over as the book draws it, and kept here
 * in a plain field, so what is decided from it here makes no page's
 * effect depend on the book's reactive answer.
 */

import { untrack } from 'svelte';
import { heardRevision, onFactsMoved } from './steps-facts';
import { LAPSED, sameAnswer, type Answer } from './steps-lapsed';
import type { Place } from './steps-landing';

export class Heard {
	// The changes heard when the answer drawn was asked: one heard since
	// puts it out of date.
	#at = heardRevision();
	// The answer drawn, as the book last handed it over.
	#drawn: Answer | null = null;
	// Told once an answer asked after a heard change is drawn: a reader
	// that read nothing while it was asked depends on this, so it reads
	// the new answer even when that leaves the drawn one in place.
	#caughtUp = $state(0);
	#catchUps = 0;
	#again: () => void;

	/** `again` asks the book's question again; `signal` is aborted as the
	 *  page goes, and nothing is heard after. */
	constructor(again: () => void, signal: AbortSignal) {
		this.#again = again;
		onFactsMoved(this.#heard.bind(this), signal);
	}

	/** A change was heard: an answer drawn may name a step the backend no
	 *  longer gives, so its question is asked again. One that lapsed is
	 *  asked for already, and one for nobody reads nothing. */
	#heard(): void {
		const drawn = this.#drawn;
		if (!drawn || drawn.key === LAPSED || Object.keys(drawn.steps).length === 0) return;
		this.#again();
	}

	/** The answer to draw in place of `drawn` for `next`, asked with `at`
	 *  changes heard: `drawn` itself, numbered as `next`, when the two
	 *  are alike, so nothing that read it runs again; else `next`. The
	 *  count is written, never read here: a draw inside a page's effect
	 *  must not make that effect depend on it. */
	drawn(drawn: Answer | null, next: Answer, at: number): Answer {
		if (at !== this.#at) this.#caughtUp = ++this.#catchUps;
		this.#at = at;
		if (sameAnswer(drawn, next)) {
			drawn!.seq = next.seq;
			return (this.#drawn = drawn!);
		}
		return (this.#drawn = next);
	}

	/** `lapsed`, the answer drawn once it lapsed, is drawn now. */
	lapsed(lapsed: Answer): Answer {
		return (this.#drawn = lapsed);
	}

	/** Whether a change was heard since the answer drawn was asked. */
	#outdated(): boolean {
		return this.#drawn !== null && this.#at !== heardRevision();
	}

	/** `drawn`, as the place it answers, while it is up to date: one out
	 *  of date answers no place, but keeps its number, so none for an
	 *  older place is drawn over it. */
	answered(drawn: Answer | null): Place | null {
		if (!drawn || !this.#outdated()) return drawn;
		return { key: LAPSED, seq: drawn.seq };
	}

	/** `drawn` while it is up to date, else nothing; a reader then hears
	 *  once the new answer is drawn. */
	current(drawn: Answer | null): Answer | null {
		if (!this.#outdated()) return drawn;
		void this.#caughtUp;
		return null;
	}

	/** Ask again when the answer drawn is for the place `key` and out of
	 *  date: untracked, since a page's effect handing its question over
	 *  calls this, and asking reads the book's reactive answer. */
	askIfStale(key: string): void {
		if (this.#drawn?.key === key && this.#outdated()) untrack(this.#again);
	}
}
