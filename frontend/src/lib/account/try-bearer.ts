// The bearer a tracker write's try sends with. A write starts with the
// bearer its account has then, if any; each try reads it again, since a
// held write waits long enough for the token to be refreshed meanwhile,
// and a write that started with none may find one once the account has
// settled. Shared by the watched-episode push and the list editor's
// fan-out, so both decide a write with no bearer the same way.

import type { Provider } from './types';
import { SupersededError, type HeldWrite } from './save-when-allowed';

/** A try that found no bearer to send with, nor one the write started
 *  with, its account still the user's: nothing was sent, and the write
 *  was not saved. */
export class NoBearerError extends Error {
	constructor(readonly provider: Provider) {
		super(`no bearer for ${provider}`);
	}
}

/** The bearer `provider`'s account holds as a try starts, else the one
 *  the write `started` with. With neither, the account is asked as the
 *  try would ask it with one: a change begun meanwhile starts the try
 *  over, and an account gone leaves nothing of the write, which ends
 *  in `SupersededError`, unsent and unreported. Otherwise the try ends
 *  in {@link NoBearerError}. */
export async function bearerNow(
	deps: { bearerFor: (provider: Provider) => string | null | Promise<string | null> },
	provider: Provider,
	started: string | null,
	held: HeldWrite
): Promise<string> {
	const now = (await deps.bearerFor(provider)) ?? started;
	if (now !== null) return now;
	held.restartIfChanging?.();
	if (held.left().length === 0) throw new SupersededError();
	throw new NoBearerError(provider);
}
