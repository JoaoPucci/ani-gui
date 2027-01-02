// The busy notice of a held tracker write, on the toast stack: its words,
// naming the tracker by its display name, its live countdown and what a
// screen reader hears of it; the notice of a progress write whose
// connection dropped, while it is tried again and once it could not be
// saved; and the report of a progress write that could not be saved.
// Split from `busy-save.ts`, which re-exports it, so each file stays
// inside the CRAP gate's per-file bar.

import type { Provider } from './types';
import { secondsLeft, startCountdown } from './busy-countdown';
import { toastStore } from '$lib/toasts/store.svelte';
import { m } from '$lib/paraglide/messages';

/** A tracker's display name; the provider id for one without a name. */
export function providerName(provider: Provider): string {
	if (provider === 'anilist') return m.account_provider_anilist();
	if (provider === 'mal') return m.account_provider_mal();
	return provider;
}

/** The notice's words with `seconds` left: the wait — naming the
 *  tracker that refused, both trackers when it is not the one the save
 *  is for, and no busy tracker when the refusal named none (Kitsu's 429
 *  on the id resolve or a map read) — or, once it is over, that the save is going. */
function busyText(provider: Provider, seconds: number, refusedBy: Provider | null): string {
	const name = providerName(provider);
	if (seconds <= 0) return m.account_busy_saving_now({ provider: name });
	if (refusedBy === null) return m.account_busy_saving_unnamed({ provider: name, seconds });
	if (refusedBy === provider) return m.account_busy_saving({ provider: name, seconds });
	return m.account_busy_saving_for({ busy: providerName(refusedBy), provider: name, seconds });
}

/** A real one-shot timer, wrapped in arrows: `setTimeout` called off an
 *  object is an "Illegal invocation" in Chromium. */
export function after(ms: number, tick: () => void): () => void {
	const handle = setTimeout(() => tick(), ms);
	return () => clearTimeout(handle);
}

/** The clock a held write's wait and its notice are measured on: one
 *  that runs on steadily, whatever is done to the wall clock. */
export function monotonic(): number {
	return performance.now();
}

/** The toast shown while a write to `provider` waits `seconds`, after
 *  `refusedBy` refused it — the tracker the refusal named, when it named
 *  one, which may be another than the write's: `noticeBusyUntil`, with
 *  the wait ending `seconds` from now. Returns its id. */
export function noticeBusy(
	provider: Provider,
	seconds: number,
	refusedBy: Provider | null = null
): string {
	return noticeBusyUntil(provider, monotonic() + seconds * 1000, refusedBy);
}

/** The toast shown while a write to `provider` waits until `deadlineMs`
 *  on the wait's clock, after `refusedBy` refused it. It counts the time
 *  left down in place, read from that deadline — so one put up again
 *  part-way through a wait shows what is left of it — and then says the
 *  save is going; it stays up until taken down — by the write it is
 *  about, a newer write, or the user — and its timer stops whenever it
 *  leaves, when `onClose` is called. Returns its id. */
export function noticeBusyUntil(
	provider: Provider,
	deadlineMs: number,
	refusedBy: Provider | null = null,
	onClose?: () => void
): string {
	let stop: (() => void) | null = null;
	const id = toastStore.push({
		kind: 'info',
		message: busyText(provider, secondsLeft(deadlineMs, monotonic()), refusedBy),
		duration: null,
		onClose: () => {
			stop?.();
			onClose?.();
		}
	});
	// The wait's own clock, so the notice says the save is going when it
	// does.
	stop = startCountdown(deadlineMs, {
		now: monotonic,
		after,
		// The number changes on screen each second without being read out;
		// the save going is announced.
		show: (left) => toastStore.update(id, busyText(provider, left, refusedBy), { silent: left > 0 })
	});
	return id;
}

/** The notice shown, pinned, while a write whose connection dropped is
 *  tried again, saying `text`, announcing `spoken`, and calling
 *  `onClose` when it leaves the stack. Returns its id. */
export function noticeRetrying(text: string, spoken: string = text, onClose?: () => void): string {
	return toastStore.push({
		kind: 'warning',
		message: text,
		announcement: spoken,
		duration: null,
		onClose
	});
}

/** Say `text`, that a write could not be saved, in notice `id` where it
 *  stands — the notice that said it was being tried again — or, when
 *  that notice is no longer up, in a new one. It stays until the user
 *  closes it, or a newer save that covers it lands
 *  (`unsaved-notices.ts`). Returns the id of the notice that says it. */
export function noticeUnsaved(id: string | null, text: string, spoken: string = text): string {
	if (id !== null && toastStore.has(id)) {
		toastStore.update(id, text, { kind: 'error', announcement: spoken });
		return id;
	}
	return toastStore.push({ kind: 'error', message: text, announcement: spoken, duration: null });
}

/** The error toast for a progress write that could not be saved. */
export function reportProgressNotSaved(provider: Provider): void {
	toastStore.push({
		kind: 'error',
		message: m.account_progress_save_failed({ provider: providerName(provider) })
	});
}
