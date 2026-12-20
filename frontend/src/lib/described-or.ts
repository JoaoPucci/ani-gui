/**
 * The words a catch block shows a failure with, when finding them can
 * throw. Wording a failure reads the error it was handed
 * (`describeError` reads its fields, and some mappers wait on a cache
 * lookup), and a catch that throws while wording skips everything after
 * it: the failure is never shown, a busy flag it would clear stays up,
 * and the throw rejects out of a flow nobody holds the promise of.
 *
 * `describedOr` asks `describe` for the words and, when it throws,
 * logs the throw on one console.error line under `what` and answers
 * with `plain` (the generic "something went wrong" sentence unless the
 * caller has its own). It never throws on account of `describe`.
 */
import { m } from '$lib/paraglide/messages';

export function describedOr(
	what: string,
	describe: (error: unknown) => string,
	error: unknown,
	plain: () => string = () => m.errors_reason_generic()
): string {
	try {
		return describe(error);
	} catch (thrown) {
		console.error(`${what}:`, thrown);
		return plain();
	}
}
