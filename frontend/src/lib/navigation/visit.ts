/**
 * One visit to a page, and the reads it started.
 *
 * A read holds one of the API lane's six connections until it answers
 * (`$lib/backend/lanes`), and Chromium queues every request past the
 * sixth. A read the page started and nobody will read after the viewer
 * left — a show's details, its similar titles, a row's match, the
 * settings — went on holding its connection, and enough of them left
 * the next page's own reads waiting behind them.
 *
 * So each page begins a visit and hands its signal to every read it
 * starts; the page's cleanup ends the visit, which cancels whatever is
 * still out. A page whose component outlives a change of what it shows
 * — one show's page moving to another — begins a visit per show and
 * ends the old one as the next begins.
 *
 * A cancelled read rejects with the abort. Nothing of an ended visit
 * may reach the screen as a failure or as nothing to show: a page
 * passes the reads it answers from through `keep`, which settles while
 * the visit lasts and never after, so neither a late answer nor the
 * abort itself is shown about a visit the viewer left.
 */

/** One visit to a page. */
export interface Visit {
	/** The signal every read of the visit takes. */
	readonly signal: AbortSignal;
	/** The visit has ended. */
	readonly ended: boolean;
	/** The viewer has left: every read of the visit still out is
	 *  cancelled. Ending twice changes nothing. */
	end(): void;
	/** `read`, settled as it settles while the visit lasts; once the
	 *  visit has ended, a promise that never settles — neither the
	 *  answer nor the failure (the abort among them) is passed on. */
	keep<T>(read: Promise<T>): Promise<T>;
}

export function beginVisit(): Visit {
	const controller = new AbortController();
	const { signal } = controller;
	return {
		signal,
		get ended() {
			return signal.aborted;
		},
		end: () => controller.abort(),
		keep: <T>(read: Promise<T>) =>
			new Promise<T>((resolve, reject) => {
				read.then(
					(value) => {
						if (!signal.aborted) resolve(value);
					},
					(error: unknown) => {
						if (!signal.aborted) reject(error);
					}
				);
			})
	};
}

/** A read of `visit` that `until` cancels as well, while it is out. What
 *  waits on its answer after, a refill, is the visit's alone. */
export async function readUntil<T>(
	visit: Pick<Visit, 'signal'>,
	until: AbortSignal,
	read: (signal: AbortSignal) => Promise<T>
): Promise<T> {
	const either = new AbortController();
	const stop = () => either.abort();
	for (const signal of [visit.signal, until]) {
		if (signal.aborted) stop();
		signal.addEventListener('abort', stop, { once: true });
	}
	try {
		return await read(either.signal);
	} finally {
		until.removeEventListener('abort', stop);
	}
}

/** Visits that follow one another: a read asked again supersedes the
 *  one before, as a show's list entry is read again after a save. */
export interface VisitSeries {
	/** Ends the current visit, if any, and begins the next. */
	next(): Visit;
	/** Ends the current visit: the page has gone. */
	end(): void;
}

export function visitSeries(): VisitSeries {
	let current: Visit | null = null;
	return {
		next() {
			current?.end();
			current = beginVisit();
			return current;
		},
		end() {
			current?.end();
		}
	};
}
