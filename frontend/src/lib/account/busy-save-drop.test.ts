// The notice of a tracker write whose connection dropped, on the toast
// stack: one per tracker and show, up at the first drop, gone when a
// try lands, and saying where it stands that the save was not made once
// every try dropped.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { saveWhenTrackerAllows, UnreachedError, type DropWords } from './busy-save';
import { SupersededError, type HeldWrite } from './save-when-allowed';
import { DROP_RETRY_GAPS_S } from './connection-drop';
import { toastStore } from '$lib/toasts/store.svelte';
import { accountStore } from './store.svelte';

/** The backend could not reach the tracker. */
const dropped = () =>
	Object.assign(new Error('unreachable'), {
		status: 503,
		detail: JSON.stringify({ kind: 'network', key: 'error.network.unreachable' })
	});

/** AniList holding the write back for `secs`. */
const busy = (secs: number) =>
	Object.assign(new Error('rate limited'), {
		status: 429,
		detail: JSON.stringify({ retry_after_secs: secs, refused_by: 'anilist' })
	});

/** The tracker refused the write. */
const refused = () =>
	Object.assign(new Error('rejected'), {
		status: 422,
		detail: JSON.stringify({ kind: 'tracker_rejected', key: 'error.account.tracker_rejected' })
	});

const words = (episode: number): DropWords => ({
	retrying: `retrying ${episode}`,
	failed: `not saved ${episode}`
});

/** The whole retry window, and a second past it. */
const WINDOW_MS = DROP_RETRY_GAPS_S.reduce((a, b) => a + b, 0) * 1000 + 1000;

const rows = () => toastStore.items.map((t) => ({ kind: t.kind, message: t.message }));

beforeEach(() => {
	vi.useFakeTimers();
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
});
afterEach(() => {
	for (const item of [...toastStore.items]) toastStore.dismiss(item.id);
	vi.useRealTimers();
});

describe('a write whose connection dropped', () => {
	it('puts up one notice at the first drop, and takes it down when a try lands', async () => {
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows('anilist', '500', write, undefined, undefined, words(5));
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		expect(toastStore.items[0].duration).toBeNull();
		// The second drop goes quietly: still the one notice.
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(write).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await pending).toBe('saved');
		expect(rows()).toEqual([]);
	});

	it('says in place that it was not saved once every try dropped, and that stays', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'501',
			write,
			undefined,
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		const id = toastStore.items[0].id;
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		const ended = await pending;
		expect(ended).toBeInstanceOf(UnreachedError);
		expect((ended as UnreachedError).cause).toMatchObject({ status: 503 });
		expect(write).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		// The same notice, changed where it stands, pinned until closed.
		expect(toastStore.items.map((t) => [t.id, t.kind, t.message, t.duration])).toEqual([
			[id, 'error', 'not saved 5', null]
		]);
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('keeps quiet once the viewer closed the notice, and says it was not saved in a new one', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'502',
			write,
			undefined,
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		toastStore.dismiss(toastStore.items[0].id);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + DROP_RETRY_GAPS_S[1] * 1000);
		expect(write).toHaveBeenCalledTimes(3);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('takes its notice down and rethrows a refusal that comes on a later try', async () => {
		const no = refused();
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(no);
		const pending = saveWhenTrackerAllows(
			'anilist',
			'503',
			write,
			undefined,
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await pending).toBe(no);
		expect(rows()).toEqual([]);
	});

	it('keeps quiet after the viewer closed the notice, also when AniList held it back in between', async () => {
		// A drop, a 429 whose busy notice replaced the closed one, a drop
		// again: the viewer already said they had read it.
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(busy(2))
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows('anilist', '505', write, undefined, undefined, words(5));
		await vi.advanceTimersByTimeAsync(0);
		toastStore.dismiss(toastStore.items[0].id);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		// The busy notice is the rate limit's, and says its own thing.
		expect(rows().map((r) => r.kind)).toEqual(['info']);
		await vi.advanceTimersByTimeAsync(2000);
		expect(write).toHaveBeenCalledTimes(3);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await pending).toBe('saved');
		expect(rows()).toEqual([]);
	});

	it('shows the notice again after a busy wait the viewer left alone', async () => {
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(busy(2))
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows('anilist', '506', write, undefined, undefined, words(5));
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 2000);
		expect(write).toHaveBeenCalledTimes(3);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await pending).toBe('saved');
	});

	it('fails at once, with no notice, when the caller gave no words for one', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const ended = await saveWhenTrackerAllows('anilist', '504', write).catch((e: unknown) => e);
		expect(ended).toMatchObject({ status: 503 });
		expect(ended).not.toBeInstanceOf(UnreachedError);
		expect(write).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([]);
	});
});

describe('a dropped write and a newer one for the same show', () => {
	it('drops the retrying write, unsent, and its notice with it', async () => {
		// Episode 5's save is being tried again; episode 6 plays and its save
		// starts. Episode 5's would only take the show back down.
		const five = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const held = saveWhenTrackerAllows(
			'anilist',
			'510',
			five,
			['progress'],
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		let land: (v: string) => void = () => {};
		const six = saveWhenTrackerAllows(
			'anilist',
			'510',
			() => new Promise<string>((r) => (land = r)),
			['progress'],
			undefined,
			words(6)
		);
		// The newer write takes the notice down at once.
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await held).toBeInstanceOf(SupersededError);
		expect(five).toHaveBeenCalledTimes(1);
		land('six');
		expect(await six).toBe('six');
		expect(rows()).toEqual([]);
	});

	it('says nothing of a last try a newer write took over while it was on its way', async () => {
		// Episode 5's last try hangs on a connection that will not answer;
		// episode 6 starts meanwhile. The try then drops: no wait follows
		// it, and it is still superseded, not reported.
		let dropLast: (e: unknown) => void = () => {};
		const five = vi.fn<() => Promise<string>>();
		for (let i = 0; i < DROP_RETRY_GAPS_S.length; i += 1) five.mockRejectedValueOnce(dropped());
		five.mockImplementationOnce(() => new Promise<string>((_, reject) => (dropLast = reject)));
		const held = saveWhenTrackerAllows(
			'anilist',
			'512',
			five,
			['progress'],
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(five).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		const six = saveWhenTrackerAllows('anilist', '512', async () => 'six', ['progress']);
		expect(await six).toBe('six');
		dropLast(dropped());
		expect(await held).toBeInstanceOf(SupersededError);
		expect(rows()).toEqual([]);
	});

	it('says only the newer one was not saved when both gave up', async () => {
		const five = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const first = saveWhenTrackerAllows(
			'anilist',
			'511',
			five,
			['progress'],
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await first).toBeInstanceOf(UnreachedError);
		const six = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const second = saveWhenTrackerAllows(
			'anilist',
			'511',
			six,
			['progress'],
			undefined,
			words(6)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		// While the newer one is tried again, the older one's words stay.
		expect(rows()).toEqual([
			{ kind: 'error', message: 'not saved 5' },
			{ kind: 'warning', message: 'retrying 6' }
		]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await second).toBeInstanceOf(UnreachedError);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 6' }]);
	});
});

describe('dropped writes of several shows or trackers', () => {
	it('each get their own notice', async () => {
		const drops = () => vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const all = [
			saveWhenTrackerAllows('anilist', '520', drops(), undefined, undefined, words(1)),
			saveWhenTrackerAllows('anilist', '521', drops(), undefined, undefined, words(2)),
			saveWhenTrackerAllows('mal', '520', drops(), undefined, undefined, words(3))
		].map((p) => p.catch((e: unknown) => e));
		await vi.advanceTimersByTimeAsync(0);
		expect(rows().map((r) => r.message)).toEqual(['retrying 1', 'retrying 2', 'retrying 3']);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		for (const ended of await Promise.all(all)) expect(ended).toBeInstanceOf(UnreachedError);
		expect(rows().map((r) => r.message)).toEqual(['not saved 1', 'not saved 2', 'not saved 3']);
	});
});

describe('a dropped write whose account leaves', () => {
	const as = (user_id: string) => ({
		access_token: `tok-${user_id}`,
		refresh_token: null,
		expires_at_epoch_s: 4_000_000_000,
		user_id,
		username: 'u',
		avatar_url: null
	});
	beforeEach(() => {
		accountStore.setConnected('anilist', as('u1'));
	});
	afterEach(() => {
		accountStore.setDisconnected('anilist');
	});

	it('keeps a save\'s "not saved" up when the save that lands is another user\'s', async () => {
		// Episode 5 could not be saved to u1's list; the tracker is then
		// signed in as u2, whose save of episode 6 lands. u1's list still
		// lacks episode 5.
		const five = saveWhenTrackerAllows(
			'anilist',
			'535',
			(held) => {
				held.sending?.({ progress: 5 });
				return Promise.reject(dropped());
			},
			['progress'],
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await five).toBeInstanceOf(UnreachedError);
		accountStore.setConnected('anilist', as('u2'));
		const sixAs = (user: string) =>
			saveWhenTrackerAllows(
				'anilist',
				'535',
				(held) => {
					held.sending?.({ progress: 6 });
					return Promise.resolve('six');
				},
				['progress'],
				{ user }
			);
		await sixAs('u2');
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
		// The same user's covering save still takes it down.
		accountStore.setConnected('anilist', as('u1'));
		await sixAs('u1');
		expect(rows()).toEqual([]);
	});

	it('is let go of without a word when the tracker is disconnected while it is tried again', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'530',
			write,
			undefined,
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		accountStore.setDisconnected('anilist');
		await vi.advanceTimersByTimeAsync(1000);
		expect(await pending).toBeInstanceOf(SupersededError);
		expect(write).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([]);
	});

	it('says it is being tried again when it drops during an account change that ends on the same user, and goes once it lands', async () => {
		// The save's try is out when the account change starts, and its
		// connection drops while the change is under way. The change may end
		// on the same user before the next try is due, and then the save is
		// tried again: the viewer is told so from the drop.
		let answer: (e: unknown) => void = () => {};
		const write = vi
			.fn<() => Promise<string>>()
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (answer = reject)))
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'536',
			write,
			['progress'],
			{ user: 'u1' },
			words(5)
		);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.beginAccountChange('anilist');
		answer(dropped());
		await vi.advanceTimersByTimeAsync(0);
		expect(rows(), 'the drop, during the change').toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		await vi.advanceTimersByTimeAsync(1000);
		accountStore.setConnected('anilist', as('u1'));
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await pending).toBe('saved');
		expect(write).toHaveBeenCalledTimes(2);
		expect(rows(), 'the notice goes once the save lands').toEqual([]);
	});

	it('keeps trying through a sign-in its next try falls due in, and sends once the sign-in ends on the same user', async () => {
		// The save drops and the viewer is told it is being tried again.
		// They press "Sign in again", and the browser sign-in takes longer
		// than the gap to the next try. The sign-in ends on the same user:
		// the save is still theirs, and it goes.
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'537',
			write,
			['progress'],
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 + 10_000);
		expect(write, 'no try is sent while the sign-in is under way').toHaveBeenCalledTimes(1);
		expect(rows(), 'the notice stays up through the sign-in').toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(0);
		expect(await pending).toBe('saved');
		expect(write).toHaveBeenCalledTimes(2);
		expect(rows(), 'the notice goes once the save lands, and nothing says it failed').toEqual([]);
	});

	it('says it was not saved when its last try drops during a sign-in that ends on the same user', async () => {
		// Every try dropped, the last while the viewer was signing in again.
		// The sign-in ends on the same user, whose list lacks the episode.
		let answer: (e: unknown) => void = () => {};
		const lastTry = DROP_RETRY_GAPS_S.length + 1;
		let tries = 0;
		const write = vi.fn<() => Promise<string>>(() =>
			++tries < lastTry
				? Promise.reject(dropped())
				: new Promise<string>((_, reject) => (answer = reject))
		);
		const pending = saveWhenTrackerAllows(
			'anilist',
			'538',
			write,
			['progress'],
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(write).toHaveBeenCalledTimes(DROP_RETRY_GAPS_S.length + 1);
		accountStore.setConnecting('anilist');
		answer(dropped());
		await vi.advanceTimersByTimeAsync(10_000);
		expect(rows(), 'the notice stays up through the sign-in').toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		accountStore.setConnected('anilist', as('u1'));
		await vi.advanceTimersByTimeAsync(0);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('says it was not saved when a sign-in its next try falls due in is still under way six minutes on', async () => {
		// The main process gives up on a browser sign-in after five
		// minutes; a write waits on one a minute past that, and no longer.
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'539',
			write,
			['progress'],
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		const due = DROP_RETRY_GAPS_S[0] * 1000;
		await vi.advanceTimersByTimeAsync(due + 6 * 60_000 - 1000);
		expect(rows(), 'still waiting on the sign-in').toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(write).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('is let go of within a second, saying nothing, when a newer write takes it over while it waits on a sign-in', async () => {
		// Its next try falls due during a sign-in, and it waits on the
		// sign-in. A newer write of the show, made during the sign-in and so
		// never sent, covers every field it had: it goes without a word, and
		// no notice says it was not saved.
		const write = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'540',
			write,
			['progress'],
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnecting('anilist');
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		const newer = saveWhenTrackerAllows(
			'anilist',
			'540',
			async () => 'newer',
			['progress'],
			{ user: null },
			words(6)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(1000);
		let ended: unknown = 'still waiting';
		void pending.then((e) => (ended = e));
		await vi.advanceTimersByTimeAsync(0);
		expect(ended, 'let go of within a second').toBeInstanceOf(SupersededError);
		expect(write).toHaveBeenCalledTimes(1);
		expect(rows(), 'nothing says it was not saved').toEqual([]);
		expect(await newer).toBeInstanceOf(SupersededError);
	});

	it('is let go of without a word when the tracker is signed in as another user', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'531',
			write,
			undefined,
			{ user: 'u1' },
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		accountStore.setConnected('anilist', as('u2'));
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toBeInstanceOf(SupersededError);
		expect(write).toHaveBeenCalledTimes(1);
		expect(rows()).toEqual([]);
	});
});

describe('a dropped write whose notice another write took down', () => {
	it("puts its notice up again once the newer write's has gone: only the viewer closing it keeps it quiet", async () => {
		// An older save of the show's status and episode drops, and its
		// notice goes up. A newer progress save is held back by AniList, and
		// its countdown takes the show's place while it waits. Once it has
		// landed, the older save is the show's save still waiting: nobody
		// closed its notice, and it is back.
		const older = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('older saved');
		const olderDone = saveWhenTrackerAllows(
			'anilist',
			'540',
			older,
			['status', 'progress'],
			undefined,
			words(5)
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(2))
			.mockResolvedValue('saved');
		const newerDone = saveWhenTrackerAllows('anilist', '540', newer, ['progress']);
		await vi.advanceTimersByTimeAsync(0);
		expect(
			rows().map((r) => r.kind),
			"the newer save's countdown"
		).toEqual(['info']);
		await vi.advanceTimersByTimeAsync(2000);
		expect(await newerDone).toBe('saved');
		expect(rows(), "the older save's notice, back").toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		// The older save's second try drops: the one notice stays.
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 - 2000);
		expect(older).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await olderDone).toBe('older saved');
		expect(rows()).toEqual([]);
	});

	it("stays closed when the viewer closed it before another write took the show's place", async () => {
		// The viewer closes the progress save's notice; an older save still
		// holding the show's status is then held back by AniList, and its
		// busy notice takes the show's place. The progress save's next drop
		// keeps quiet: the viewer closed its notice, whatever came after.
		let holdOlder: (e: unknown) => void = () => {};
		const older = vi
			.fn<() => Promise<string>>()
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (holdOlder = reject)))
			.mockResolvedValue('older saved');
		const olderDone = saveWhenTrackerAllows('anilist', '542', older, ['status', 'progress']);
		await vi.advanceTimersByTimeAsync(0);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('saved');
		const pending = saveWhenTrackerAllows(
			'anilist',
			'542',
			newer,
			['progress'],
			undefined,
			words(7)
		);
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 7' }]);
		toastStore.dismiss(toastStore.items[0].id);
		holdOlder(busy(1));
		await vi.advanceTimersByTimeAsync(0);
		expect(rows().map((r) => r.kind)).toEqual(['info']);
		await vi.advanceTimersByTimeAsync(1000);
		expect(await olderDone).toBe('older saved');
		expect(rows()).toEqual([]);
		// The progress save's second try drops: nothing comes back.
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000 - 1000);
		expect(newer).toHaveBeenCalledTimes(2);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await pending).toBe('saved');
		expect(rows()).toEqual([]);
	});

	it('does not put it back for a write a newer one took over while its try was on its way', async () => {
		// Episode 5's second try is out when episode 6 starts, which takes
		// the notice down. The try then drops: episode 5's save is over,
		// and its notice stays down.
		let dropSecond: (e: unknown) => void = () => {};
		const five = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (dropSecond = reject)));
		const held = saveWhenTrackerAllows(
			'anilist',
			'541',
			five,
			['progress'],
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(five).toHaveBeenCalledTimes(2);
		let land: (v: string) => void = () => {};
		const six = saveWhenTrackerAllows(
			'anilist',
			'541',
			() => new Promise<string>((r) => (land = r)),
			['progress']
		);
		expect(rows()).toEqual([]);
		dropSecond(dropped());
		await vi.advanceTimersByTimeAsync(0);
		expect(rows()).toEqual([]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await held).toBeInstanceOf(SupersededError);
		expect(rows()).toEqual([]);
		land('six');
		expect(await six).toBe('six');
	});
});

describe('the notice that a save was not saved, and a newer save that lands', () => {
	/** An attempt that says it sends `episode`, then ends as `end` does. */
	const sends =
		(episode: number, end: () => Promise<string>) =>
		(held: HeldWrite): Promise<string> => {
			held.sending?.({ progress: episode });
			return end();
		};
	const drops = () => Promise.reject(dropped());

	/** Episode 5 of show `id` given up on, its final words up. */
	async function fiveNotSaved(id: string) {
		const five = saveWhenTrackerAllows(
			'anilist',
			id,
			sends(5, drops),
			['progress'],
			undefined,
			words(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await five).toBeInstanceOf(UnreachedError);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	}

	it('goes once a newer save of a later episode lands: the tracker has it now', async () => {
		await fiveNotSaved('550');
		const six = saveWhenTrackerAllows(
			'anilist',
			'550',
			sends(6, async () => 'six'),
			['progress']
		);
		expect(await six).toBe('six');
		expect(rows()).toEqual([]);
	});

	it('goes once a newer save of the same episode lands', async () => {
		await fiveNotSaved('551');
		await saveWhenTrackerAllows(
			'anilist',
			'551',
			sends(5, async () => 'again'),
			['progress']
		);
		expect(rows()).toEqual([]);
	});

	it('stays when the newer save that lands is of an earlier episode', async () => {
		// The backend never lowers a tracker's count on a progress write:
		// episode 5 is still not there.
		await fiveNotSaved('552');
		await saveWhenTrackerAllows(
			'anilist',
			'552',
			sends(4, async () => 'four'),
			['progress']
		);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('stays when the newer save that lands sets only a status', async () => {
		await fiveNotSaved('553');
		await saveWhenTrackerAllows(
			'anilist',
			'553',
			(held) => {
				held.sending?.({ status: 'paused' });
				return Promise.resolve('paused');
			},
			['status']
		);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('stays when the newer save fails too, or never says what it sent', async () => {
		await fiveNotSaved('554');
		const refusedSix = saveWhenTrackerAllows(
			'anilist',
			'554',
			sends(6, () => Promise.reject(refused())),
			['progress']
		);
		await expect(refusedSix).rejects.toThrow('rejected');
		await saveWhenTrackerAllows('anilist', '554', async () => 'unsaid', ['progress']);
		expect(rows().map((r) => r.message)).toContain('not saved 5');
	});

	it('stays when the save that lands started before the one given up on', async () => {
		// An editor save already on its way when episode 5's save began
		// lands after episode 5 was given up on: it is not the newer save.
		let land: () => void = () => {};
		const older = saveWhenTrackerAllows(
			'anilist',
			'555',
			(held) =>
				new Promise<string>((resolve) => {
					land = () => {
						held.sending?.({ progress: 9 });
						resolve('older');
					};
				}),
			['status', 'progress']
		);
		await fiveNotSaved('555');
		land();
		expect(await older).toBe('older');
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});

	it('stays when the save that lands is for another show or tracker', async () => {
		await fiveNotSaved('556');
		await saveWhenTrackerAllows(
			'mal',
			'556',
			sends(6, async () => 'mal'),
			['progress']
		);
		await saveWhenTrackerAllows(
			'anilist',
			'557',
			sends(6, async () => 'other'),
			['progress']
		);
		expect(rows()).toEqual([{ kind: 'error', message: 'not saved 5' }]);
	});
});

describe('the notice of a dropped write, heard by a screen reader', () => {
	const spokenWords = (episode: number): DropWords => ({
		retrying: `retrying ${episode} short…`,
		failed: `not saved ${episode} short…`,
		spoken: {
			retrying: `retrying ${episode} of the whole long title`,
			failed: `not saved ${episode} of the whole long title`
		}
	});
	const said = () => toastStore.items.map((t) => [t.message, t.announcement]);

	it('announces the whole words while it shows the short ones, trying and given up', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'560',
			write,
			['progress'],
			undefined,
			spokenWords(5)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		expect(said()).toEqual([['retrying 5 short…', 'retrying 5 of the whole long title']]);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(said()).toEqual([['not saved 5 short…', 'not saved 5 of the whole long title']]);
	});

	it('announces the whole words in a new notice too, once the viewer closed the first', async () => {
		const write = vi.fn<() => Promise<string>>().mockRejectedValue(dropped());
		const pending = saveWhenTrackerAllows(
			'anilist',
			'561',
			write,
			['progress'],
			undefined,
			spokenWords(6)
		).catch((e: unknown) => e);
		await vi.advanceTimersByTimeAsync(0);
		toastStore.dismiss(toastStore.items[0].id);
		await vi.advanceTimersByTimeAsync(WINDOW_MS);
		expect(await pending).toBeInstanceOf(UnreachedError);
		expect(said()).toEqual([['not saved 6 short…', 'not saved 6 of the whole long title']]);
	});
});

describe("a dropped write and a newer write's notice for the same show", () => {
	it("says it is being tried again once the newer write's countdown has gone", async () => {
		// The list editor's save of a status and an episode is out when the
		// episode watched next starts its own save, which AniList holds back
		// for ten seconds. The older save's connection drops meanwhile, and
		// again at its next try: the newer save's countdown stays the show's
		// while it waits, and once it has landed the older save, still
		// tried again, says so.
		let dropOlder: (e: unknown) => void = () => {};
		const older = vi
			.fn<() => Promise<string>>()
			.mockImplementationOnce(() => new Promise<string>((_, reject) => (dropOlder = reject)))
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('status saved');
		const olderDone = saveWhenTrackerAllows(
			'anilist',
			'560',
			older,
			['status', 'progress'],
			undefined,
			words(5)
		);
		await vi.advanceTimersByTimeAsync(0);
		const newer = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(busy(10))
			.mockResolvedValue('saved');
		const newerDone = saveWhenTrackerAllows('anilist', '560', newer, ['progress']);
		await vi.advanceTimersByTimeAsync(0);
		expect(
			rows().map((r) => r.kind),
			"the newer save's countdown"
		).toEqual(['info']);

		dropOlder(dropped());
		await vi.advanceTimersByTimeAsync(0);
		expect(
			rows().map((r) => r.kind),
			"still the newer save's countdown"
		).toEqual(['info']);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(older, "the older save's second try drops too").toHaveBeenCalledTimes(2);
		expect(rows().map((r) => r.kind)).toEqual(['info']);

		await vi.advanceTimersByTimeAsync(10_000 - DROP_RETRY_GAPS_S[0] * 1000);
		expect(await newerDone).toBe('saved');
		expect(rows(), 'the older save, still tried again').toEqual([
			{ kind: 'warning', message: 'retrying 5' }
		]);
		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[1] * 1000);
		expect(await olderDone).toBe('status saved');
		expect(rows()).toEqual([]);
	});

	it("keeps saying it is being tried again through a newer write's start that lands at once", async () => {
		// The list editor's save of a status and an episode drops and is
		// tried again. The episode watched next saves meanwhile, and lands
		// at once: the status is still the older save's to send, and its
		// notice stays where it is.
		const older = vi
			.fn<() => Promise<string>>()
			.mockRejectedValueOnce(dropped())
			.mockResolvedValue('status saved');
		const olderDone = saveWhenTrackerAllows(
			'anilist',
			'561',
			older,
			['status', 'progress'],
			undefined,
			words(5)
		);
		await vi.advanceTimersByTimeAsync(0);
		const notice = toastStore.items[0]?.id;
		expect(rows()).toEqual([{ kind: 'warning', message: 'retrying 5' }]);

		expect(await saveWhenTrackerAllows('anilist', '561', async () => 'saved', ['progress'])).toBe(
			'saved'
		);
		expect(rows(), 'the newer save landed').toEqual([{ kind: 'warning', message: 'retrying 5' }]);
		expect(toastStore.items[0]?.id, 'the same notice, never taken down').toBe(notice);

		await vi.advanceTimersByTimeAsync(DROP_RETRY_GAPS_S[0] * 1000);
		expect(await olderDone).toBe('status saved');
		expect(rows()).toEqual([]);
	});
});
