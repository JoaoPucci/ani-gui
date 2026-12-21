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
