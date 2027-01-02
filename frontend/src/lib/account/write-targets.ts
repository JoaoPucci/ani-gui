// Which trackers a save fans out to, and the bearer it starts with:
// every connected tracker, and one in the middle of a sign-in or an
// account change that began from a user (`change-origin.ts`). A save
// made then is listed under that user, waits for the change to settle
// before its first try (`account-settle.ts`), and goes only if the
// change ends on that user; its first try reads the bearer again. The
// bearer handed out for such a tracker before then is the one its
// account had as the change began, and is never sent: no try is made
// until the change has settled.

import type { Provider } from './types';
import { accountStore } from './store.svelte';
import { freshBearerFor } from './fresh-bearer';
import { midChange } from './account-settle';
import { listAccounts, type ListedAccount } from './held-account';

/** Whether a save made now to `provider` waits for a change of its
 *  account that began from a user. */
function waitsOnChange(provider: Provider): boolean {
	return midChange(provider) && accountStore.changeOrigin[provider] !== null;
}

/** The trackers a save made now fans out to. */
export function writeTargets(): Provider[] {
	return (Object.keys(accountStore.byProvider) as Provider[]).filter(
		(p) => accountStore.byProvider[p].kind === 'connected' || waitsOnChange(p)
	);
}

/** The bearer a save to `provider` goes with (`freshBearerFor`), or,
 *  while it waits on a change, the one the change began from. A change
 *  it was waiting on as the lookup began, settled by the time the lookup
 *  answers, is read again: the lookup answered for the change, and the
 *  bearer is the one it settled on. Whatever this answers, each try of
 *  the save reads the bearer again (`try-bearer.ts`). */
export async function writeBearer(provider: Provider): Promise<string | null> {
	const waited = waitsOnChange(provider);
	const now = await freshBearerFor(provider);
	if (now !== null) return now;
	if (waitsOnChange(provider)) return accountStore.changeOrigin[provider]?.access_token ?? null;
	return waited ? writeBearer(provider) : null;
}

/** The accounts a list-editor save or removal made now is listed under,
 *  read before anything is awaited: those of the trackers it goes to
 *  (`writeTargets`), a tracker mid-change under the user the change
 *  began from. The flight that locks the show's editor, and the partial
 *  retry it may leave, are bound to them. */
export function listWriteTargets(): Record<string, ListedAccount> {
	return listAccounts(writeTargets());
}
