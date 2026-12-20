// The detail page's live-entry read, as a function of three things it
// cannot own: how to read every connected tracker, whether the page
// still wants this read, and how to wait. The component hands those in
// and applies the outcome; the loop — attempt, classify the failure,
// plan the next attempt, wait, check the read is still wanted — lives
// here where it can be run against fakes.

import { describeError } from '$lib/play/describe-error';
import { m } from '$lib/paraglide/messages';
import { pickSeedEntry } from './list-entry-view';
import { classifyReadFailure, planReadRetry, type ReadFailure } from './read-retry';
import type { EntryView } from './types';
import { settleOnThrow } from '$lib/settle-on-throw';

export type ReadOutcome =
	/** Every tracker answered; `entry` is the seed to edit from, or null
	 *  when no tracker has the show. */
	| { kind: 'ok'; entry: EntryView | null }
	/** A newer read took over while this one was in flight or waiting;
	 *  nothing from it applies. */
	| { kind: 'superseded' }
	/** The plan ran out; `last` is the failure it ended on. */
	| { kind: 'failed'; last: ReadFailure };

export interface ReadDeps {
	/** Read every connected tracker's entry; rejects on the first
	 *  tracker that cannot be read, so a partial picture never seeds. */
	readAll: () => Promise<(EntryView | null)[]>;
	/** Whether this read is still the one the page wants. */
	isCurrent: () => boolean;
	/** Wait `ms` before the next attempt. */
	sleep: (ms: number) => Promise<void>;
}

/**
 * What the list control says beside itself when a read ends: the
 * tracker's rate limit, in the backend envelope's words — "busy, try
 * again in about N s" when it named a wait — or the generic
 * rate-limit sentence when the body carried no envelope to read. The
 * status already said 429; only the backend's own `rate_limited`
 * envelope can say more than that, and nothing may say less. Nothing
 * for any other outcome: a plain failure disables the control as
 * before, an answer needs no caption.
 */
export function readFailureNotice(outcome: ReadOutcome): string | null {
	if (outcome.kind !== 'failed' || !outcome.last.rateLimited) return null;
	const { envelope } = outcome.last;
	return envelope?.kind === 'rate_limited' ? describeError(envelope) : m.detail_list_rate_limited();
}

/** Run the read to an outcome, retrying on the plan in `read-retry`.
 *  The show page starts it with nobody to catch for it: a throw from
 *  the wait or the currency check, rather than from the read itself,
 *  is logged and ends the read failed, so the control leaves its
 *  loading look. */
export async function readEntryWithRetry(deps: ReadDeps): Promise<ReadOutcome> {
	const failures: ReadFailure[] = [];
	try {
		return await readUntilOutcome(deps, failures);
	} catch (thrown) {
		console.error('list-entry-read: the read could not go on', thrown);
		return { kind: 'failed', last: failures.at(-1) ?? classifyReadFailure(thrown) };
	}
}

async function readUntilOutcome(deps: ReadDeps, failures: ReadFailure[]): Promise<ReadOutcome> {
	for (;;) {
		try {
			const views = await deps.readAll();
			if (!deps.isCurrent()) return { kind: 'superseded' };
			return { kind: 'ok', entry: pickSeedEntry(views) };
		} catch (e) {
			if (!deps.isCurrent()) return { kind: 'superseded' };
			const failure = classifyReadFailure(e);
			failures.push(failure);
			const delay = planReadRetry(failures);
			if (delay === null) return { kind: 'failed', last: failure };
			await deps.sleep(delay);
			if (!deps.isCurrent()) return { kind: 'superseded' };
		}
	}
}

/** Where a read's outcome goes on the show page. */
export interface EntryReadSink {
	/** The read answered: the entry to edit from, or null for none. */
	answered(entry: EntryView | null): void;
	/** The read failed: the editor leaves its loading look, disabled,
	 *  with `notice` beside it, if any. */
	failed(notice: string | null): void;
}

/** Apply a read's `outcome` to the page. A quiet read (a reconcile
 *  after a write) that failed changes nothing. The page starts the read
 *  with nobody holding its promise: a step that throws while applying a
 *  loud read's outcome lets the editor out of its loading look,
 *  disabled with no notice, as a failed read does. Logged once; never
 *  rejects. */
export function applyReadOutcome(
	outcome: ReadOutcome,
	quiet: boolean,
	sink: EntryReadSink
): Promise<void> {
	return settleOnThrow(
		'list entry: the read could not be applied',
		() => {
			if (outcome.kind === 'superseded') return;
			if (outcome.kind === 'ok') return sink.answered(outcome.entry);
			if (!quiet) sink.failed(readFailureNotice(outcome));
		},
		() => {
			if (!quiet && outcome.kind !== 'superseded') sink.failed(null);
		}
	);
}
