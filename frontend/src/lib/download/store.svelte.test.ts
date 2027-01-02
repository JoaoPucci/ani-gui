// @vitest-environment happy-dom
//
// Svelte 5's `$state` rune compiles via the SvelteKit Vite plugin
// loaded by vitest.config.ts. The store class is a plain object —
// no component lifecycle — so we exercise it as ordinary TypeScript.
// happy-dom is required because Svelte's runtime initializes a
// `$.async_mode_flag` against `globalThis` and asserts a Document
// is available even outside components.
import { beforeEach, describe, expect, it } from 'vitest';
import {
	downloadStore,
	parseProgressStatus,
	terminalReport,
	parseRateReport,
	includedIn,
	missingFrom,
	unavailableEpisode
} from './store.svelte';

describe('downloadStore', () => {
	beforeEach(() => {
		// The store is a module singleton. Reset by dismissing every
		// item so each test starts with an empty list.
		for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	});

	const baseArgs = {
		title: 'Demon Slayer',
		episode: '5',
		mode: 'sub',
		quality: '1080',
		destDir: '/tmp/dl'
	};

	it('a queued row is a download in progress, and a cancel reaches its controller', () => {
		const id = downloadStore.add(baseArgs);
		const other = downloadStore.add(baseArgs);
		const ctrl = new AbortController();
		downloadStore.markQueued(id, ctrl);
		const row = downloadStore.items.find((i) => i.id === id);
		expect(row?.status).toBe('queued');
		expect(row?.abort).toBe(ctrl);
		expect(downloadStore.items.find((i) => i.id === other)?.status).toBe('pending');
		expect(downloadStore.active.map((i) => i.id)).toContain(id);
		downloadStore.cancel(id);
		expect(ctrl.signal.aborted).toBe(true);
		expect(downloadStore.items.some((i) => i.id === id)).toBe(false);
	});

	it('add() prepends a pending row and returns its id', () => {
		const id = downloadStore.add(baseArgs);
		expect(id).toMatch(/^dl-\d+$/);
		expect(downloadStore.items).toHaveLength(1);
		const row = downloadStore.items[0];
		expect(row.id).toBe(id);
		expect(row.status).toBe('pending');
		expect(row.title).toBe('Demon Slayer');
		expect(row.episode).toBe('5');
		expect(row.rangeTotal).toBeNull();
		expect(row.currentEp).toBeNull();
	});

	it('add() infers rangeTotal from a "M-N" episode string', () => {
		// Range size is computed up front, which the bar and the dock
		// set each episode's place against. 5..12 is 8.
		const id = downloadStore.add({ ...baseArgs, episode: '5-12' });
		const row = downloadStore.items.find((i) => i.id === id);
		expect(row?.rangeTotal).toBe(8);
	});

	it('rangeTotal stays null for non-range episode strings', () => {
		const id = downloadStore.add({ ...baseArgs, episode: '5' });
		expect(downloadStore.items.find((i) => i.id === id)?.rangeTotal).toBeNull();
	});

	it('markActive flips status, attaches the AbortController, and refreshes startedAt', () => {
		const id = downloadStore.add(baseArgs);
		const ctrl = new AbortController();
		const before = downloadStore.items[0].startedAt;
		// Force a measurable timestamp delta so the assertion is
		// meaningful even on fast machines.
		const stamp = before + 1000;
		const realNow = Date.now;
		Date.now = () => stamp;
		try {
			downloadStore.markActive(id, ctrl);
		} finally {
			Date.now = realNow;
		}
		const row = downloadStore.items[0];
		expect(row.status).toBe('active');
		expect(row.abort).toBe(ctrl);
		expect(row.startedAt).toBe(stamp);
	});

	it('a download fetched in parts and joined stays one running row throughout', () => {
		// The video part's speed, the audio part's, the zero the tool
		// reports as it ends, and the join, which reports nothing: one
		// download, never back to pending, its start time kept.
		const id = downloadStore.add(baseArgs);
		downloadStore.markActive(id, new AbortController());
		const started = downloadStore.items[0].startedAt;
		for (const speed of [2_457_600, 2_662_400, 184_320, 163_840, 0]) {
			downloadStore.setProgress(id, `status.download.rate ${speed}`);
			expect(downloadStore.items).toHaveLength(1);
			expect(downloadStore.items[0]).toMatchObject({
				id,
				status: 'active',
				speed,
				startedAt: started
			});
		}
		downloadStore.markDone(id, '/tmp/dl');
		expect(downloadStore.items).toHaveLength(1);
		expect(downloadStore.items[0].status).toBe('done');
	});

	it('setProgress stores the latest line and parses currentEp from "Playing episode N..."', () => {
		const id = downloadStore.add({ ...baseArgs, episode: '5-7' });
		downloadStore.setProgress(id, 'Playing episode 6 ...');
		expect(downloadStore.items[0].progress).toBe('Playing episode 6 ...');
		expect(downloadStore.items[0].currentEp).toBe(6);
	});

	it('setProgress preserves the last currentEp when a non-matching line arrives', () => {
		// `[download] 50%` shouldn't reset currentEp to null — only
		// `Playing episode N...` updates it. Prevents the dock label
		// flickering between "Episode 6" and an empty state on every
		// progress tick.
		const id = downloadStore.add({ ...baseArgs, episode: '5-7' });
		downloadStore.setProgress(id, 'Playing episode 6 ...');
		downloadStore.setProgress(id, '[download] 50% of 80MiB');
		expect(downloadStore.items[0].currentEp).toBe(6);
		expect(downloadStore.items[0].progress).toBe('[download] 50% of 80MiB');
	});

	it('handles half-episode progress like "Playing episode 1061.5..."', () => {
		const id = downloadStore.add(baseArgs);
		downloadStore.setProgress(id, 'Playing episode 1061.5 ...');
		expect(downloadStore.items[0].currentEp).toBe(1061.5);
	});

	it('markDone flips status, captures destDir, drops abort, marks unseen', () => {
		const id = downloadStore.add(baseArgs);
		downloadStore.markActive(id, new AbortController());
		downloadStore.markDone(id, '/var/anime');
		const row = downloadStore.items[0];
		expect(row.status).toBe('done');
		expect(row.destDir).toBe('/var/anime');
		expect(row.abort).toBeNull();
		expect(row.unseen).toBe(true);
	});

	it('markError captures the message and marks unseen for the dock badge', () => {
		const id = downloadStore.add(baseArgs);
		downloadStore.markError(id, 'upstream 503');
		const row = downloadStore.items[0];
		expect(row.status).toBe('error');
		expect(row.error).toBe('upstream 503');
		expect(row.abort).toBeNull();
		expect(row.unseen).toBe(true);
	});

	it('exposes `active` and `hasActive` derived views', () => {
		const a = downloadStore.add(baseArgs);
		const b = downloadStore.add(baseArgs);
		downloadStore.markActive(a, new AbortController());
		expect(downloadStore.hasActive).toBe(true);
		expect(downloadStore.active.map((r) => r.id).sort()).toEqual([a, b].sort());
		downloadStore.markDone(a, '/x');
		downloadStore.markDone(b, '/y');
		expect(downloadStore.active).toEqual([]);
		expect(downloadStore.hasActive).toBe(false);
	});

	it('unseenCount counts done / error rows the dock has not surfaced yet', () => {
		const a = downloadStore.add(baseArgs);
		const b = downloadStore.add(baseArgs);
		downloadStore.markDone(a, '/x');
		downloadStore.markError(b, 'boom');
		expect(downloadStore.unseenCount).toBe(2);
	});

	it('markAllSeen clears the unseen flag and is a no-op when nothing is unseen', () => {
		const a = downloadStore.add(baseArgs);
		downloadStore.markDone(a, '/x');
		downloadStore.markAllSeen();
		expect(downloadStore.unseenCount).toBe(0);
		// Second call must not allocate a new items array if every
		// row is already seen — guards a wasted state notification.
		const before = downloadStore.items;
		downloadStore.markAllSeen();
		expect(downloadStore.items).toBe(before);
	});

	it('cancel() aborts the controller and dismisses the row immediately', () => {
		const id = downloadStore.add(baseArgs);
		const ctrl = new AbortController();
		downloadStore.markActive(id, ctrl);
		const aborted = new Promise<void>((resolve) =>
			ctrl.signal.addEventListener('abort', () => resolve())
		);
		downloadStore.cancel(id);
		// Item is gone — the catch handler in start.ts will fire
		// after the abort propagates, but markError's .map finds
		// no item and is a no-op (stops the row from briefly
		// flashing red on cancel).
		expect(downloadStore.items.find((i) => i.id === id)).toBeUndefined();
		return expect(aborted).resolves.toBeUndefined();
	});

	it('cancel() of an unknown id is a safe no-op', () => {
		// The dock guards against double-clicks already, but even
		// a stale handler firing post-dismiss must not throw.
		expect(() => downloadStore.cancel('dl-nonexistent')).not.toThrow();
	});

	it('dismiss removes a row by id', () => {
		const id = downloadStore.add(baseArgs);
		downloadStore.dismiss(id);
		expect(downloadStore.items).toHaveLength(0);
	});

	it('setProgress leaves rows other than the targeted id untouched', () => {
		// Pins the identity branch in setProgress's .map — without
		// it, an event for one download would clobber the progress
		// line on every other row.
		const a = downloadStore.add(baseArgs);
		const b = downloadStore.add(baseArgs);
		downloadStore.setProgress(a, 'Playing episode 3 ...');
		const rowB = downloadStore.items.find((i) => i.id === b);
		expect(rowB?.progress).toBeNull();
		expect(rowB?.currentEp).toBeNull();
	});

	it('markAllSeen clears unseen on a mix of seen + unseen rows in one pass', () => {
		const a = downloadStore.add(baseArgs);
		const b = downloadStore.add(baseArgs);
		downloadStore.markDone(a, '/x'); // unseen=true
		downloadStore.markAllSeen(); // first pass clears a
		// b never went unseen — it's still pending. The second pass's
		// .map branch must keep it as-is.
		downloadStore.markDone(b, '/y'); // unseen=true again
		downloadStore.markAllSeen();
		expect(downloadStore.unseenCount).toBe(0);
	});

	it("cancel doesn't call .abort() when the row was still pending (no controller)", () => {
		// The early-out for `item.abort == null` exists so cancelling
		// a row that hadn't started yet doesn't crash on `.abort()`.
		const id = downloadStore.add(baseArgs);
		// Explicitly do NOT call markActive — abort stays null.
		expect(() => downloadStore.cancel(id)).not.toThrow();
		expect(downloadStore.items.find((i) => i.id === id)).toBeUndefined();
	});
});

describe('parseProgressStatus', () => {
	it('recognizes a bare report key', () => {
		expect(parseProgressStatus('status.download.already_here')).toEqual({
			key: 'already_here',
			path: null
		});
		expect(parseProgressStatus('status.download.repackage_retry')).toEqual({
			key: 'repackage_retry',
			path: null
		});
		expect(parseProgressStatus('status.download.still_looking')).toEqual({
			key: 'still_looking',
			path: null
		});
		expect(parseProgressStatus('status.download.retry_ffmpeg')).toEqual({
			key: 'retry_ffmpeg',
			path: null
		});
	});

	it('keeps the path after the first space verbatim, spaces and all', () => {
		expect(
			parseProgressStatus('status.download.abandoned_claim /dl/My Show Episode 1.mp4')
		).toEqual({ key: 'abandoned_claim', path: '/dl/My Show Episode 1.mp4' });
		expect(parseProgressStatus('status.download.claim_pending C:\\dl\\Show Episode 2.mp4')).toEqual(
			{ key: 'claim_pending', path: 'C:\\dl\\Show Episode 2.mp4' }
		);
	});

	it('reads the episode an earlier file includes, and that file', () => {
		const s = parseProgressStatus('status.download.included 2 1');
		expect(s).toEqual({ key: 'included', path: '2 1' });
		expect(s && includedIn(s)).toEqual({ episode: '2', first: '1' });
		for (const rest of ['', ' 2', ' 2 1 0', ' two']) {
			const odd = parseProgressStatus(`status.download.included${rest}`);
			expect(odd && includedIn(odd)).toBeNull();
		}
		expect(includedIn({ key: 'already_here', path: '2 1' })).toBeNull();
	});

	it('reads the episode missing, and the file before it that may hold it', () => {
		const s = parseProgressStatus('status.download.missing 2 1');
		expect(s).toEqual({ key: 'missing', path: '2 1' });
		expect(s && includedIn(s)).toBeNull();
		expect(s && missingFrom(s)).toEqual({ episode: '2', first: '1' });
		for (const rest of ['', ' 2', ' 2 1 0']) {
			const odd = parseProgressStatus(`status.download.missing${rest}`);
			expect(odd && missingFrom(odd)).toBeNull();
		}
		expect(missingFrom({ key: 'included', path: '2 1' })).toBeNull();
	});

	it('reads the episode a range skipped as unavailable, and keeps every one it skipped', () => {
		const s = parseProgressStatus('status.download.unavailable 5');
		expect(s).toEqual({ key: 'unavailable', path: '5' });
		expect(s && unavailableEpisode(s)).toBe('5');
		// The list of every episode skipped says it at the end, not the
		// last report.
		expect(terminalReport(s)).toBeNull();
		for (const rest of ['', ' 5 1']) {
			const odd = parseProgressStatus(`status.download.unavailable${rest}`);
			expect(odd && unavailableEpisode(odd)).toBeNull();
		}
		expect(unavailableEpisode({ key: 'missing', path: '5' })).toBeNull();

		const id = downloadStore.add({
			title: 'Frieren',
			episode: '4-8',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		downloadStore.setProgress(id, 'Playing episode 5');
		downloadStore.setProgress(id, 'status.download.unavailable 5');
		downloadStore.setProgress(id, 'Playing episode 6');
		downloadStore.setProgress(id, 'status.download.unavailable 7');
		downloadStore.setProgress(id, 'Playing episode 8');
		expect(downloadStore.items.find((i) => i.id === id)?.skipped).toEqual(['5', '7']);
		downloadStore.dismiss(id);
	});

	it('does not recognize tool output or unknown report names', () => {
		// An older frontend against a newer backend shows no report for
		// such a line rather than pretending to know the key, and the
		// dock never shows the line itself.
		expect(parseProgressStatus('[download]  42.0% of 310MiB')).toBeNull();
		expect(parseProgressStatus('status.download.brand_new_report')).toBeNull();
		expect(parseProgressStatus('Playing episode 3')).toBeNull();
	});

	it('setProgress carries the parsed report and a later raw line clears it', () => {
		const id = downloadStore.add({
			title: 'Demon Slayer',
			episode: '5',
			mode: 'sub',
			quality: '1080',
			destDir: '/tmp/dl'
		});
		downloadStore.setProgress(id, 'status.download.already_here');
		expect(downloadStore.items[0].progressStatus).toEqual({ key: 'already_here', path: null });
		downloadStore.setProgress(id, '[download] 100%');
		expect(downloadStore.items[0].progressStatus).toBeNull();
		expect(downloadStore.items[0].progress).toBe('[download] 100%');
	});
});

describe('terminalReport', () => {
	it('keeps the reports that explain an ended download', () => {
		// already_here, abandoned_claim and claim_pending are the last
		// thing the backend says before done or error — the row they
		// belong on is the terminal one, where the user can still read
		// them and, for a claim, act on the path.
		for (const key of ['already_here', 'abandoned_claim', 'claim_pending'] as const) {
			const s = { key, path: key === 'already_here' ? null : '/dl/Show Episode 1.mp4' };
			expect(terminalReport(s)).toEqual(s);
		}
	});

	it('drops the transient retries a terminal row must not claim', () => {
		// A download that retried through ffmpeg and later failed for
		// another reason did not fail because of the retry — showing
		// "retrying" as a finished row's explanation would be false.
		expect(terminalReport({ key: 'repackage_retry', path: null })).toBeNull();
		expect(terminalReport({ key: 'retry_ffmpeg', path: null })).toBeNull();
		// The video sources' watchdog line says nothing of how a download ended.
		expect(terminalReport({ key: 'still_looking', path: null })).toBeNull();
		expect(terminalReport(null)).toBeNull();
	});
});

describe('speed reports', () => {
	it('reads the backend rate report as bytes a second', () => {
		expect(parseRateReport('status.download.rate 1572864')).toBe(1572864);
		expect(parseRateReport('status.download.rate 0')).toBe(0);
		expect(parseRateReport('status.download.rate')).toBeNull();
		expect(parseRateReport('status.download.rate fast')).toBeNull();
		expect(parseRateReport('Playing episode 3')).toBeNull();
	});

	it('keeps the speed on the item and leaves the progress line as it was', () => {
		const id = downloadStore.add({
			title: 'Frieren',
			episode: '7',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		downloadStore.markActive(id, new AbortController());
		downloadStore.setProgress(id, 'Matched Frieren');
		downloadStore.setProgress(id, 'status.download.rate 2048');
		const item = downloadStore.items.find((i) => i.id === id);
		expect(item?.speed).toBe(2048);
		expect(item?.progress).toBe('Matched Frieren');
		downloadStore.setProgress(id, 'Playing episode 2');
		expect(downloadStore.items.find((i) => i.id === id)?.speed).toBe(2048);
		downloadStore.dismiss(id);
	});

	it('the first speed report ends the still-looking line', () => {
		// The video sources say they are still looking while no source
		// has served the episode. A speed report means the transfer has
		// begun, and nothing else would replace the line before it ends.
		const id = downloadStore.add({
			title: 'Frieren',
			episode: '7',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		downloadStore.markActive(id, new AbortController());
		downloadStore.setProgress(id, 'status.download.still_looking');
		downloadStore.setProgress(id, 'status.download.rate 2048');
		const item = downloadStore.items.find((i) => i.id === id);
		expect(item?.speed).toBe(2048);
		expect(item?.progressStatus).toBeNull();
		expect(item?.progress).toBeNull();
		downloadStore.dismiss(id);
	});
});
