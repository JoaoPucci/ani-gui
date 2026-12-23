/**
 * Where each viewer a page shows goes from where they stand, as the
 * backend answers it (`POST /api/availability/steps`,
 * `backend/src/offer/steps.rs`): Continue's episode, the steps either
 * side of the episode playing, and the range a download opens on.
 *
 * A page hands over what it holds, one ask per viewer under a key of
 * its own, each time any of it changes (`update`). A page draws only
 * the answer to the question it holds now (`now`, `drawAnswered`):
 * nothing until it arrives, and nothing from an answer to another
 * question while the one held now is out, so no surface names an
 * episode worked out for a count, an audio or a history row it no
 * longer holds. A history row read again unchanged asks nothing new,
 * and its answer stays drawn. An action waits for the
 * answer to what the page holds now (`when`), asking for it again when
 * the last one failed, and gets no answer when that fails too: the page
 * then says it could not check ($lib/availability/steps-click). Whether
 * the question for the place held now failed is `failed`, which a page
 * draws as the same. A question that failed is asked again by itself
 * after a longer pause ($lib/availability/steps-later), so a page that
 * says so does not stay that way while the viewer presses nothing. One
 * question is out at a time; places that change meanwhile are asked
 * once it answers, or fails. An answer that is not a list of answers
 * is a failed one ($lib/availability/steps-kept `askAll`), and so is a
 * throw asking, or keeping an answer, which is logged. A failed answer
 * leaves the last one drawn, and an answer for a place older than the
 * one drawn is kept but not drawn.
 *
 * The answers a reader gave are kept for it, and a page asking only
 * what that reader has answered before is answered at once, by any
 * book: a page come back to draws in its final look at once. An answer
 * that says when to ask again (one that read something that lapses,
 * with the video sources on) is kept only until then
 * ($lib/availability/steps-kept), and a book drawing it asks its
 * question again then ($lib/availability/steps-lapse). Meanwhile no
 * page draws the old answer, which that question may not give again,
 * so nothing it named is taken back: each draws as it does before an
 * answer until the new one lands.
 *
 * With the switch on, what the sources keep changes as plays and
 * downloads ask them, and a step can move with no question changing: a
 * download finds two episodes one video. A book hears each change the
 * backend says ($lib/availability/steps-facts) and asks its question
 * again at once. Until the new answer lands, the one drawn is still
 * drawn (`drawAnswered`), so no label blinks away, but nothing acts on
 * it (`now` gives nothing, `when` waits), and an answer read before a
 * change said while it was asked is not acted on either: it is asked
 * again. A new answer alike to the one drawn leaves the drawing as it
 * was, so nothing that read it up to date runs again, while a reader
 * that got nothing from `now` meanwhile reads the new answer.
 */

import { untrack } from 'svelte';
import type { Steps, StepsAsk } from './steps';
import {
	askedBy,
	byViewer,
	factsRevision,
	keptBy,
	keptFor,
	recall,
	type Asks,
	type Reader
} from './steps-kept';
import { asksNow, landed, unanswered } from './steps-landing';
import { Lapse } from './steps-lapse';
import { takeAll } from './steps-take';
import { AskedLater } from './steps-later';
import { answeredFor, drawnFor, lapse, LAPSED, sameAnswer, type Answer } from './steps-lapsed';
import { heardRevision, onFactsMoved } from './steps-facts';

export class StepsBook {
	#ask: Reader;
	#kept: Map<string, Steps>;
	#answer = $state<Answer | null>(null);
	// The changes to what the sources keep the book had heard of when
	// the answer drawn was asked ($lib/availability/steps-facts): one
	// heard since puts it out of date.
	#heardAt = heardRevision();
	// Told once an answer asked after a heard change is drawn: a reader
	// that read nothing while it was asked depends on this, so it reads
	// the new answer even when that leaves the drawn one in place.
	#caughtUp = $state(0);
	#catchUps = 0;
	#wanted = $state('');
	// Each place the page held, numbered in order: an answer is drawn
	// only over one for an older place.
	#seq = 0;
	#asks: Asks = [];
	#out: Promise<void> | null = null;
	#failed = false;
	// The place whose question failed for good, until the page moves.
	#failedFor = $state<string | null>(null);
	// Aborted as the page goes: its questions are dropped, and nothing
	// more is asked or drawn.
	#ended = new AbortController();
	// The answer drawn, when it says when to ask again: its question is
	// then asked again ($lib/availability/steps-lapse).
	#lapse = new Lapse<Answer>(this.#lapsed.bind(this), this.#ended.signal);
	// A question that failed for good, asked again by itself.
	#later = new AskedLater(this.settled.bind(this), this.#ended.signal);

	constructor(ask: Reader) {
		this.#ask = ask;
		this.#kept = keptBy(ask);
		onFactsMoved(this.#factsMoved.bind(this), this.#ended.signal);
	}

	/** What the page holds now: one ask per viewer, by key. */
	update(asks: Record<string, StepsAsk>): void {
		if (this.#ended.signal.aborted) return;
		const entries = Object.entries(asks);
		const key = JSON.stringify(entries);
		if (key === this.#wanted) {
			// The same question, its answer out of date: asked again. Read
			// untracked, so a page's effect handing its question over does
			// not run again for every answer drawn.
			untrack(() => {
				if (this.#answer?.key === key && this.#outdated()) this.#start();
			});
			return;
		}
		this.#wanted = key;
		// A place held anew is asked anew: no failure is known for it yet.
		this.#failedFor = null;
		const seq = ++this.#seq;
		this.#asks = entries;
		// Nobody to ask about is answered at once, asking nobody.
		if (entries.length === 0) {
			if (!this.#out) this.#draw({ key, seq, steps: {}, asked: {} }, heardRevision());
			return;
		}
		// Asked and answered before: taken at once.
		if (this.#takeKept()) return;
		this.#start();
	}

	/** Draw the place held now from the answers kept, when every one of
	 *  its asks was answered before; whether it was. */
	#takeKept(): boolean {
		const known = recall(this.#kept, this.#asks);
		if (!known) return false;
		this.#draw(
			{ key: this.#wanted, seq: this.#seq, steps: known, asked: askedBy(this.#asks) },
			heardRevision()
		);
		this.#failed = false;
		this.#later.settled(false);
		return true;
	}

	#start(): void {
		const asking = {
			ended: this.#ended.signal.aborted,
			out: this.#out !== null,
			drawn: this.#answered()?.key,
			wanted: this.#wanted
		};
		if (!asksNow(asking)) return;
		// An answer kept since is taken here, before any question goes
		// out: taken by the send itself, it would settle the send in this
		// turn, before the send is recorded as out, and leave it out for
		// good.
		if (this.#takeKept()) return;
		this.#out = this.#send();
	}

	async #send(): Promise<void> {
		while (this.#answered()?.key !== this.#wanted) {
			const asked = { key: this.#wanted, seq: this.#seq };
			const entries = this.#asks;
			const heardAt = heardRevision();
			// A throw taking it is an answer that failed ($lib/availability/
			// steps-take): the place it was for is said to have failed, or,
			// left since, the place held now is asked.
			const steps = await takeAll(
				this.#ask,
				this.#kept,
				entries,
				this.#ended.signal,
				factsRevision()
			);
			if (this.#ended.signal.aborted) break;
			// Drawn, asked for again, or settled, as $lib/availability/
			// steps-landing has it: an answer for a place since left asks
			// for the place held now, and none is drawn over a newer one.
			const then = landed({
				asked,
				whole: steps !== null,
				wanted: { key: this.#wanted, seq: this.#seq },
				drawn: this.#answered()
			});
			if (then.then === 'stop') break;
			this.#failed = then.then === 'failed';
			if (then.then === 'failed') {
				this.#failedFor = asked.key;
				break;
			}
			if (then.then === 'draw')
				this.#draw(
					{
						key: asked.key,
						seq: then.seq,
						steps: byViewer(entries, steps!),
						asked: askedBy(entries)
					},
					heardAt
				);
			// An answer that landed for an older place may answer the one
			// held now (before the first question, #start has looked).
			if (this.#takeKept()) break;
		}
		this.#out = null;
		this.#later.settled(this.#failed);
	}

	/** Draw `answer`, asked with `heardAt` changes heard. Every answer
	 *  drawn is drawn here, so a lapse is only ever for the answer drawn
	 *  now. One alike to the answer drawn leaves it drawn, numbered as
	 *  the new one. */
	#draw(answer: Answer, heardAt: number): void {
		// Written, never read here: a draw inside a page's effect must not
		// make that effect depend on it.
		if (heardAt !== this.#heardAt) this.#caughtUp = ++this.#catchUps;
		this.#heardAt = heardAt;
		if (sameAnswer(this.#answer, answer)) this.#answer!.seq = answer.seq;
		else this.#answer = answer;
		// An answer drawn for the place says its earlier failure is over:
		// a later re-ask of it (a lapse) is not a failure until it fails.
		this.#failedFor = null;
		this.#lapse.drawn(answer);
	}

	/** The answer drawn has lapsed: its question is asked again. It is
	 *  held, marked lapsed, until the new one lands, whatever place the
	 *  page holds now: no page draws from it meanwhile, and a page that
	 *  comes back to its place asks again rather than take it as held. */
	#lapsed(drawn: Answer): void {
		this.#answer = lapse(drawn);
		this.#start();
	}

	/** Whether a change to what the sources keep was heard since the
	 *  answer drawn was asked. */
	#outdated(): boolean {
		return this.#answer !== null && this.#heardAt !== heardRevision();
	}

	/** The answer drawn, as the place it answers, while it is up to
	 *  date: one out of date answers no place, but keeps its number, so
	 *  none for an older place is drawn over it. */
	#answered(): { key: string; seq: number } | null {
		const drawn = this.#answer;
		if (!drawn || !this.#outdated()) return drawn;
		return { key: LAPSED, seq: drawn.seq };
	}

	/** A change to what the sources keep was heard: an answer drawn may
	 *  name a step the backend no longer gives, so its question is asked
	 *  again. One that lapsed is asked for already, and one for nobody
	 *  reads nothing. */
	#factsMoved(): void {
		const drawn = this.#answer;
		if (!drawn || drawn.key === LAPSED || Object.keys(drawn.steps).length === 0) return;
		this.#start();
	}

	/** The page has gone: the question out is dropped, and nothing more
	 *  is asked or drawn. */
	end(): void {
		this.#ended.abort();
	}

	/** The steps drawn for the viewer `id`: the latest answer's, which
	 *  may be for a place since changed. What the book holds, for its
	 *  tests: a page draws through {@link now} or {@link drawAnswered},
	 *  never this. */
	of(id: string): Steps | undefined {
		return this.#answer?.steps[id];
	}

	/** The steps for the viewer `id` whose place reads as `ask` now:
	 *  those its reader answered for that place before, else the latest
	 *  answer when it answers `ask` for that viewer. Nothing while the
	 *  answer to `ask` is out: the latest answer to another question is
	 *  never drawn for it, nor one that lapsed and is asked again, so
	 *  nothing a page names is taken back if that fails. The latest
	 *  answer is read either way, so a drawing follows every answer that
	 *  lands even when its place is read from what is not reactive, and
	 *  one the reader gave before is drawn in the same turn the place
	 *  changes, before the change reaches {@link update}. */
	drawAnswered(id: string, ask: StepsAsk): Steps | undefined {
		const latest = answeredFor(this.#answer, id, JSON.stringify(ask));
		return keptFor(this.#kept, ask) ?? latest;
	}

	/** Whether the question for the place the page holds now failed
	 *  for good, past its short waits, with no answer drawn for it: a
	 *  page then says it could not check rather than draw an answer for
	 *  another place, or none. It still says so while the question is
	 *  asked again, and no longer once it is answered or the page holds
	 *  another place. */
	failed(): boolean {
		return unanswered(this.#failedFor, this.#answered()?.key, this.#wanted);
	}

	/** The steps for the viewer `id` as the page holds it now, or
	 *  nothing while that answer is out, after it failed, or while it is
	 *  asked again once what the sources keep changed. */
	now(id: string): Steps | undefined {
		if (this.#outdated()) {
			// Read here alone, so a reader that read an answer up to date
			// does not run again when one alike replaces it.
			void this.#caughtUp;
			return undefined;
		}
		return drawnFor(this.#answer, this.#wanted)?.steps[id];
	}

	/** Settles once no question is out, asking once more when the last
	 *  answer failed: `now` then answers for the page as it is, or,
	 *  when that failed too, with nothing. */
	settled(): Promise<void> {
		if (this.#failed || this.#outdated()) this.#start();
		return this.#out ?? Promise.resolve();
	}

	/** The steps an action on the viewer `id` acts on: `now`, once
	 *  `settled`. */
	async when(id: string): Promise<Steps | undefined> {
		await this.settled();
		return this.now(id);
	}
}
