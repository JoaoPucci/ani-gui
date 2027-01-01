// The bearer a tracker write's try sends with. The write's bearer is
// looked up as it is made, and the write is started in its runner at
// the same moment, not once the lookup has answered: a lookup can take a
// round trip (a token refreshed first), and a write started after one
// would take its place among the show's writes late, behind a newer
// write made meanwhile, and send over it. The first try waits for that
// lookup; each try reads the bearer again as it starts, since a held
// write waits long enough for the token to be refreshed meanwhile, and a
// write that began with none may find one once the account has settled.
// Shared by the watched-episode push and the list editor's fan-out, so
// both decide a write with no bearer the same way.

import type { Provider } from './types';
import { SupersededError, type HeldWrite } from './save-when-allowed';

/** A try that found no bearer to send with, nor one its last try went
 *  with or its first lookup found, its account still the user's:
 *  nothing was sent, and the write was not saved. */
export class NoBearerError extends Error {
	constructor(readonly provider: Provider) {
		super(`no bearer for ${provider}`);
	}
}

/** The bearer lookup a write makes as it is made, for its first try. A
 *  lookup that fails answers none: the try reads the bearer again. */
export function firstBearer(
	deps: { bearerFor: (provider: Provider) => string | null | Promise<string | null> },
	provider: Provider
): Promise<string | null> {
	// Asked at once, inside the promise, so a lookup that throws as it
	// is asked answers none like one that rejects.
	return new Promise<string | null>((resolve) => resolve(deps.bearerFor(provider))).catch(
		() => null
	);
}

/** The bearer `provider`'s account holds as a try starts, else the
 *  `fallback`: the one its last try went with, or its first lookup's.
 *  With neither, the account is asked as the try would ask it with one:
 *  a change begun meanwhile starts the try over, and an account gone
 *  leaves nothing of the write, which ends in `SupersededError`, unsent
 *  and unreported. Otherwise the try ends in {@link NoBearerError}. */
export async function bearerNow(
	deps: { bearerFor: (provider: Provider) => string | null | Promise<string | null> },
	provider: Provider,
	fallback: string | null,
	held: HeldWrite
): Promise<string> {
	const now = (await deps.bearerFor(provider)) ?? fallback;
	if (now !== null) return now;
	held.restartIfChanging?.();
	if (held.left().length === 0) throw new SupersededError();
	throw new NoBearerError(provider);
}
