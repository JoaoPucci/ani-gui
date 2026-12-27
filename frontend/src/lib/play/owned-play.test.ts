import { describe, expect, it, vi } from 'vitest';
import { altTitlesFromKitsu } from '$lib/api';
import {
	claimPlay,
	playArgsFor,
	playedRecord,
	playMode,
	recordPlayed,
	runOwnedPlay
} from './owned-play';

import { kitsuRefAnswer } from '$lib/testing/wire-answers';
/** A route's visit counter, as the pages keep it: it advances on every
 *  change of the show id, including a round trip back. */
function routeVisits() {
	let visit = 1;
	return {
		read: () => visit,
		move: () => {
			visit += 1;
		}
	};
}

function deferred<T>() {
	let resolve!: (v: T) => void;
	let reject!: (e: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

describe('claimPlay', () => {
	it('keeps the show and visit the play was started for', () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		expect(owner.showId).toBe('42');
		expect(owner.visit).toBe(1);
		expect(owner.isCurrent()).toBe(true);
	});

	it('is no longer current once the route moves, even back to the same show', () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		visits.move(); // to another show
		expect(owner.isCurrent()).toBe(false);
		visits.move(); // and back to 42: a later visit, not this one
		expect(owner.isCurrent()).toBe(false);
		expect(owner.showId).toBe('42');
	});
});

describe('runOwnedPlay', () => {
	it('reports a play that answers on the same visit as played and current', async () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const describe = vi.fn(async () => 'never');
		const out = await runOwnedPlay(owner, async () => 'session-1', describe);
		expect(out).toEqual({ kind: 'played', session: 'session-1', current: true });
		expect(describe).not.toHaveBeenCalled();
	});

	it('reports a play that answers after the route moved as played, not current', async () => {
		// The page opens no player for it, and so records no watch.
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const play = deferred<string>();
		const pending = runOwnedPlay(owner, () => play.promise, vi.fn());
		visits.move();
		play.resolve('session-1');
		expect(await pending).toEqual({ kind: 'played', session: 'session-1', current: false });
	});

	it('words a failure on the same visit', async () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const err = { kind: 'episode_unavailable' };
		const describe = vi.fn(async () => 'the message');
		const out = await runOwnedPlay(
			owner,
			async () => {
				throw err;
			},
			describe
		);
		expect(out).toEqual({ kind: 'failed', error: err, message: 'the message' });
		expect(describe).toHaveBeenCalledWith(err);
	});

	it('abandons a failure that lands after the route moved, without wording it', async () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const play = deferred<string>();
		const describe = vi.fn(async () => 'the message');
		const pending = runOwnedPlay(owner, () => play.promise, describe);
		visits.move();
		play.reject(new Error('no stream'));
		expect(await pending).toEqual({ kind: 'abandoned' });
		// Wording asks the cache; nobody is on that visit to read it.
		expect(describe).not.toHaveBeenCalled();
	});

	it('abandons a failure when the route moves while it is being worded', async () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const describe = vi.fn(async () => {
			// The viewer moves on while the message is being worded.
			visits.move();
			return 'the message';
		});
		const out = await runOwnedPlay(
			owner,
			async () => {
				throw new Error('no stream');
			},
			describe
		);
		expect(describe).toHaveBeenCalled();
		expect(out).toEqual({ kind: 'abandoned' });
	});

	it('lets a failure to word a failure through, as the pages did', async () => {
		const owner = claimPlay('42', routeVisits().read);
		await expect(
			runOwnedPlay(
				owner,
				async () => {
					throw new Error('no stream');
				},
				async () => {
					throw new Error('wording broke');
				}
			)
		).rejects.toThrow('wording broke');
	});

	it('abandons a round trip back to the same show too', async () => {
		const visits = routeVisits();
		const owner = claimPlay('42', visits.read);
		const play = deferred<string>();
		const pending = runOwnedPlay(
			owner,
			() => play.promise,
			vi.fn(async () => 'x')
		);
		visits.move();
		visits.move();
		play.reject(new Error('no stream'));
		expect(await pending).toEqual({ kind: 'abandoned' });
	});
});

describe('a play whose page was destroyed', () => {
	// Leaving the route destroys the page without changing its show id,
	// so the visit counter does not move; the claim must still see it.
	function page() {
		let gone = false;
		return {
			gone: () => gone,
			destroy: () => {
				gone = true;
			}
		};
	}

	it('is no longer current once the page is destroyed on the same visit', () => {
		const p = page();
		const owner = claimPlay('42', routeVisits().read, p.gone);
		expect(owner.isCurrent()).toBe(true);
		p.destroy();
		expect(owner.isCurrent()).toBe(false);
	});

	it('reports a success after the page was destroyed as not current', async () => {
		const p = page();
		const owner = claimPlay('42', routeVisits().read, p.gone);
		const play = deferred<string>();
		const pending = runOwnedPlay(owner, () => play.promise, vi.fn());
		p.destroy();
		play.resolve('session-1');
		expect(await pending).toEqual({ kind: 'played', session: 'session-1', current: false });
	});

	it('abandons a failure after the page was destroyed, without wording it', async () => {
		const p = page();
		const owner = claimPlay('42', routeVisits().read, p.gone);
		const play = deferred<string>();
		const describe = vi.fn(async () => 'x');
		const pending = runOwnedPlay(owner, () => play.promise, describe);
		p.destroy();
		play.reject(new Error('no stream'));
		expect(await pending).toEqual({ kind: 'abandoned' });
		expect(describe).not.toHaveBeenCalled();
	});
});

describe('playArgsFor', () => {
	const show = kitsuRefAnswer({
		id: '42',
		canonical_title: 'Show',
		episode_count: 12,
		subtype: 'TV',
		start_date: '2019-04-01',
		titles: { en: 'Show EN' },
		abbreviated_titles: []
	});

	it('builds the play request from the show as it was at the click', () => {
		const args = playArgsFor({
			title: 'Show',
			episode: 5,
			mode: 'dub',
			show,
			kitsuId: '42'
		});
		expect(args).toMatchObject({
			title: 'Show',
			episode: '5',
			mode: 'dub',
			episode_count: 12,
			year: 2019,
			subtype: 'TV',
			kitsu_id: '42'
		});
		expect(args.alt_titles).toEqual(altTitlesFromKitsu(show));
		expect(args.alt_titles).toContain('Show EN');
		// No quality: the backend resolves the master for every play.
		expect('quality' in args).toBe(false);
	});

	it('carries no Kitsu id when the play records none', () => {
		const args = playArgsFor({
			title: 'Show',
			episode: 5,
			mode: 'sub',
			show,
			kitsuId: undefined
		});
		expect('kitsu_id' in args).toBe(false);
	});

	it('names the remembered version, and none when none is remembered', () => {
		const base = {
			title: 'Show',
			episode: 1,
			mode: 'sub' as const,
			show,
			kitsuId: '42'
		};
		expect(playArgsFor({ ...base, version: 'standard' }).version).toBe('standard');
		expect('version' in playArgsFor(base)).toBe(false);
	});

	it("names the show's remembered captions choice, and none when none is", () => {
		const base = {
			title: 'Show',
			episode: 1,
			mode: 'sub' as const,
			show,
			kitsuId: '42'
		};
		expect(playArgsFor({ ...base, caption: 'es-419' }).caption).toBe('es-419');
		expect('caption' in playArgsFor(base)).toBe(false);
	});

	it('takes a missing show as no metadata', () => {
		const args = playArgsFor({
			title: 'Show',
			episode: 1,
			mode: 'sub',
			show: null,
			kitsuId: '42'
		});
		expect(args).toMatchObject({ episode_count: null, year: null, subtype: null });
	});
});

describe("playArgsFor — a guessed card's row", () => {
	const base = {
		title: 'Show',
		episode: 3,
		mode: 'sub' as const,
		show: null,
		kitsuId: undefined
	};

	it("names the guessed card's row when given, and only then", () => {
		expect(playArgsFor({ ...base, guessRow: 'listing:show-1' }).guess_row).toBe('listing:show-1');
		expect('guess_row' in playArgsFor(base)).toBe(false);
	});

	it("names the card's row of a session no guess opened when given, and only then", () => {
		expect(playArgsFor({ ...base, cardRow: 'listing:show-1' }).card_row).toBe('listing:show-1');
		expect('card_row' in playArgsFor(base)).toBe(false);
	});

	it("names the guessed card's guess when given, and only then", () => {
		const args = playArgsFor({ ...base, guessId: '42', guessRow: 'listing:show-1' });
		expect(args.guess_id).toBe('42');
		expect('kitsu_id' in args).toBe(false);
		expect('guess_id' in playArgsFor(base)).toBe(false);
	});

	it('names the show a guessed session plays apart from its pick when given, and only then', () => {
		const args = playArgsFor({
			...base,
			guessId: '9999',
			shownId: '42',
			guessRow: 'listing:show-1'
		});
		expect(args.shown_id).toBe('42');
		expect('shown_id' in playArgsFor(base)).toBe(false);
	});
});

describe('playedRecord', () => {
	const args = { title: 'Show', episode: '5', mode: 'sub' } as const;

	it('records and mirrors a play no guess opened under the show', () => {
		expect(playedRecord(args, '42', false, {})).toEqual({
			args: { ...args, kitsu_id: '42' },
			mirror: true
		});
	});

	it("neither records nor mirrors a card's play the backend kept off its line", () => {
		// A player mounted again after "Keep watching this" plays the old
		// show before it read the pick back: the line names another show.
		expect(playedRecord(args, '42', false, { line_kept: true })).toEqual({
			args,
			mirror: false
		});
		// The session's own args name the page's show: that id goes too.
		expect(playedRecord({ ...args, kitsu_id: '42' }, '42', false, { line_kept: true })).toEqual({
			args,
			mirror: false
		});
	});

	it("records and mirrors a guess's play that landed on the card's own listing", () => {
		expect(playedRecord(args, '42', true, { own_listing: true })).toEqual({
			args: { ...args, kitsu_id: '42' },
			mirror: true
		});
	});

	it("records no id and mirrors nothing for a guess's play that landed elsewhere", () => {
		const guessed = { ...args, guess_row: 'listing:show-1' };
		expect(playedRecord(guessed, '42', true, { own_listing: false })).toEqual({
			args: guessed,
			mirror: false
		});
		expect(playedRecord(guessed, '42', true, {})).toEqual({ args: guessed, mirror: false });
	});

	it('records no id for an empty one', () => {
		expect(playedRecord(args, '', false, {})).toEqual({ args, mirror: true });
	});
});

describe('playArgsFor — warms', () => {
	it('marks a warm as a prefetch, which records no Continue Watching', () => {
		const args = playArgsFor({
			title: 'Show',
			episode: 3,
			mode: 'sub',
			show: null,
			kitsuId: '42',
			prefetch: true
		});
		expect(args.prefetch).toBe(true);
	});

	it('leaves a click unmarked', () => {
		const args = playArgsFor({
			title: 'Show',
			episode: 3,
			mode: 'sub',
			show: null,
			kitsuId: '42'
		});
		expect('prefetch' in args).toBe(false);
	});
});

describe('playMode', () => {
	it('reads anything but dub as sub', () => {
		expect(playMode({ mode: 'dub' })).toBe('dub');
		expect(playMode({ mode: 'sub' })).toBe('sub');
		expect(playMode({ mode: 'weird' })).toBe('sub');
		expect(playMode(null)).toBe('sub');
	});
});

describe('recordPlayed', () => {
	const show = kitsuRefAnswer({ episode_count: 12, status: 'finished' });
	const args = { title: 'Show', episode: '5', mode: 'sub' } as const;

	it('stamps the watch and mirrors it to the trackers for the clicked show', async () => {
		const markWatched = vi.fn(async () => {});
		const syncTrackers = vi.fn(async () => {});
		recordPlayed(
			{ args, showId: '42', episode: 5, show, mirror: true },
			{ markWatched, syncTrackers }
		);
		// Named for the notice of a watch the history did not take.
		expect(markWatched).toHaveBeenCalledWith(args, {
			key: '42',
			show: { title: 'Title', single: false },
			episode: 5
		});
		expect(syncTrackers).toHaveBeenCalledWith('42', 5, 12, true, { title: 'Title', single: false });
	});

	it('mirrors nothing for a guessed match, and still stamps the watch', () => {
		const markWatched = vi.fn(async () => {});
		const syncTrackers = vi.fn(async () => {});
		recordPlayed(
			{ args, showId: '42', episode: 5, show, mirror: false },
			{ markWatched, syncTrackers }
		);
		expect(markWatched).toHaveBeenCalledWith(args, expect.objectContaining({ episode: 5 }));
		expect(syncTrackers).not.toHaveBeenCalled();
	});

	it('mirrors nothing for an episode the session could not verify, and still stamps the watch', () => {
		// A row past Kitsu's count no reading reached: an appended extra
		// or a whole episode, unknown which. The tracker would clamp its
		// number to its own total and read the show as watched to there.
		const markWatched = vi.fn(async () => {});
		const syncTrackers = vi.fn(async () => {});
		recordPlayed(
			{ args, showId: '42', episode: 13, show, mirror: true, unverified: true },
			{ markWatched, syncTrackers }
		);
		expect(markWatched).toHaveBeenCalledWith(args, expect.objectContaining({ episode: 13 }));
		expect(syncTrackers).not.toHaveBeenCalled();
	});

	it('swallows a failed stamp or mirror — both are best-effort', async () => {
		const markWatched = vi.fn(async () => {
			throw new Error('down');
		});
		const syncTrackers = vi.fn(async () => {
			throw new Error('down');
		});
		expect(() =>
			recordPlayed(
				{ args, showId: '42', episode: 5, show: null, mirror: true },
				{ markWatched, syncTrackers }
			)
		).not.toThrow();
		// No record of the show: named by the play's own title.
		expect(syncTrackers).toHaveBeenCalledWith('42', 5, null, false, {
			title: 'Show',
			single: false
		});
	});

	it('settles once both writes have, without rejecting when either fails', async () => {
		const markWatched = vi.fn(async () => {
			throw new Error('down');
		});
		const syncTrackers = vi.fn(async () => {
			throw new Error('down');
		});
		await expect(
			recordPlayed(
				{ args, showId: '42', episode: 5, show, mirror: true },
				{ markWatched, syncTrackers }
			)
		).resolves.toBeUndefined();
	});
});
