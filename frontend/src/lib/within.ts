/**
 * A wait with an end: `answer` as it settles, or `late` once `ms` have
 * passed without it. For a control that is held while it waits on a
 * read with no limit of its own. Only the wait ends: the read runs on,
 * and what it answers after that reaches nobody here.
 */
export function within<T, L>(ms: number, answer: Promise<T>, late: L): Promise<T | L> {
	return new Promise((resolve, reject) => {
		const wait = setTimeout(() => resolve(late), ms);
		answer.then(resolve, reject).finally(() => clearTimeout(wait));
	});
}

/** What `ask` answers within `ms`, or null: it failed, or is late. One
 *  that is late is ended by the signal it was asked with, so its request
 *  holds no connection. */
export async function answeredWithin<T>(
	ms: number,
	ask: (stop: AbortSignal) => Promise<T>
): Promise<T | null> {
	const stop = new AbortController();
	const settled = await within(
		ms,
		ask(stop.signal).then(
			(answer) => ({ answer }),
			() => ({ answer: null })
		),
		null
	);
	if (settled === null) stop.abort();
	return settled && settled.answer;
}

/** What ends as soon as any of `signals` does, for a request more than
 *  one thing gives up: the page going, and its own bound. */
export function endedByAny(...signals: (AbortSignal | undefined)[]): AbortSignal {
	return AbortSignal.any(signals.filter((s) => s !== undefined));
}
