// Switching the player to the show picked for its card: the same
// episode, from the same point, on the picked show's own stream.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { CreateSessionResponse, KitsuAnimeRef, PlayArgs, PlayStreamArgs } from '$lib/api';
import { switchShow, type SwitchShowDeps, type SwitchRequest } from './switch-show';

function ref(id: string, title: string | null): KitsuAnimeRef {
	return {
		id,
		canonical_title: title as string,
		titles: {},
		abbreviated_titles: [],
		slug: null,
		synopsis: null,
		start_date: '2000-03-03',
		end_date: null,
		episode_count: 13,
		average_rating: null,
		subtype: 'OVA',
		status: 'finished',
		age_rating: null,
		popularity_rank: null,
		poster_image: null,
		cover_image: null
	};
}

const RIGHT = ref('4013', 'JoJo no Kimyou na Bouken (2000)');
const CARD = 'listing:jojos-bizarre-adventure-2000-5182';
const SESSION: CreateSessionResponse = {
	session_id: 'session-2',
	media_url: '/s/t/file.mp4',
	media_kind: 'mp4',
	cache_hit: false,
	subtitles: []
};

function deps(over: Partial<SwitchShowDeps> = {}) {
	const calls: string[] = [];
	const d: SwitchShowDeps = {
		resolve: vi.fn(async () => {
			calls.push('resolve');
			return SESSION;
		}),
		record: vi.fn(() => void calls.push('record')),
		carry: vi.fn(() => void calls.push('carry')),
		noteSwitch: vi.fn(() => void calls.push('note')),
		open: vi.fn(async () => {
			calls.push('open');
			return true;
		}),
		played: vi.fn(
			(_showId: string, _session: CreateSessionResponse, requested: number) => requested
		),
		carryRate: vi.fn(),
		forget: vi.fn(() => void calls.push('forget')),
		plan: vi.fn(async () => ({ episode: null })),
		openInside: vi.fn(() => {
			calls.push('inside');
			return null;
		}),
		landed: vi.fn(() => true),
		isCurrent: () => true,
		...over
	};
	return { d, calls };
}

const request = (over: Partial<SwitchRequest> = {}): SwitchRequest => ({
	to: RIGHT,
	episode: 2,
	at: 14.5,
	row: CARD,
	mode: 'sub',
	...over
});

describe('switching to the picked show', () => {
	it("asks for the picked show's own stream of the same episode, by its own title and id", async () => {
		const { d } = deps();
		expect(await switchShow(d, request())).toBe('switched');
		const args = vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs;
		expect(args).toMatchObject({
			title: RIGHT.canonical_title,
			episode: '2',
			mode: 'sub',
			kitsu_id: RIGHT.id,
			subtype: 'OVA',
			year: 2000
		});
		// No guess travels with it: the show is the user's pick.
		expect(args.guess_row).toBeUndefined();
		expect(args.guess_id).toBeUndefined();
	});

	it("asks the backend to write no history on resolving, at a click's priority", async () => {
		// A viewer who leaves before the player opens, or a player that
		// cannot open, leaves the history as it was: the watch is recorded
		// once the player opened. Not a warm, so not a prefetch.
		const { d } = deps();
		await switchShow(d, request());
		const args = vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs;
		expect(args.record_later).toBe(true);
		expect(args.prefetch).toBeUndefined();
		const recorded = vi.mocked(d.record).mock.calls[0][0] as PlayArgs;
		expect(recorded.record_later).toBeUndefined();
	});

	it('records the play, carries the point over, tells the next session, then opens it', async () => {
		const { d, calls } = deps();
		await switchShow(d, request());
		// The next page is told before it opens; the play is recorded once
		// it has.
		expect(calls).toEqual(['resolve', 'carry', 'note', 'open', 'record']);
		expect(d.record).toHaveBeenCalledWith(
			expect.objectContaining({ kitsu_id: RIGHT.id }),
			SESSION,
			2
		);
		expect(d.carry).toHaveBeenCalledWith(RIGHT.id, 2, 14.5);
		expect(d.noteSwitch).toHaveBeenCalledWith(CARD, RIGHT.canonical_title);
		expect(d.open).toHaveBeenCalledWith(RIGHT.id, SESSION, 2, CARD);
	});

	it('changes nothing when the stream cannot be had', async () => {
		const { d, calls } = deps({
			resolve: vi.fn(async () => Promise.reject(new Error('no stream')))
		});
		expect(await switchShow(d, request())).toBe('failed');
		expect(calls).toEqual([]);
	});

	it('changes nothing for a viewer who left the player meanwhile', async () => {
		// Left while the stream was on its way: the play was asked, and
		// nothing follows it.
		let here = true;
		const { d, calls } = deps({
			resolve: vi.fn(async () => {
				calls.push('resolve');
				here = false;
				return SESSION;
			}),
			isCurrent: () => here
		});
		expect(await switchShow(d, request())).toBe('abandoned');
		expect(calls).toEqual(['resolve']);
	});

	it('asks for no stream and keeps nothing for a viewer who left while where the pick stands was read', async () => {
		// As Continue checks the viewer is still there before it keeps a
		// place and asks for the play.
		const { d, calls } = deps({
			plan: vi.fn(async () => ({ episode: 2, opens: { episode: 1, at: 1440 }, holds_to: 2 })),
			isCurrent: () => false
		});
		expect(await switchShow(d, request({ episode: 1 }))).toBe('abandoned');
		expect(calls).toEqual([]);
		expect(d.openInside).not.toHaveBeenCalled();
	});

	it('abandons, rather than fails, a stream that cannot be had once the viewer left', async () => {
		// A failure said on the page the viewer went to would be about a
		// player they are no longer on. They leave while the stream is on
		// its way.
		let here = true;
		const { d, calls } = deps({
			resolve: vi.fn(async () => {
				here = false;
				return Promise.reject(new Error('no stream'));
			}),
			isCurrent: () => here
		});
		expect(await switchShow(d, request())).toBe('abandoned');
		expect(d.resolve).toHaveBeenCalledTimes(1);
		expect(calls).toEqual([]);
	});

	it('abandons a player that could not be opened once the viewer left, leaving nothing behind', async () => {
		let here = true;
		const { d } = deps({
			open: vi.fn(async () => {
				here = false;
				return false;
			}),
			isCurrent: () => here
		});
		expect(await switchShow(d, request())).toBe('abandoned');
		expect(d.record).not.toHaveBeenCalled();
		expect(d.forget).toHaveBeenCalledWith(RIGHT.id, CARD);
	});

	it('abandons, recording nothing, a switch whose navigation a later one overtook', async () => {
		// SvelteKit's goto resolves, too, when a later navigation overtook
		// it: the page never landed on the pick's player.
		let here = true;
		const { d } = deps({
			open: vi.fn(async () => {
				here = false;
				return true;
			}),
			landed: vi.fn(() => false),
			isCurrent: () => here
		});
		expect(await switchShow(d, request())).toBe('abandoned');
		expect(d.landed).toHaveBeenCalledWith(RIGHT.id, SESSION.session_id);
		expect(d.record).not.toHaveBeenCalled();
		expect(d.forget).toHaveBeenCalledWith(RIGHT.id, CARD);
	});

	it('fails at once for a show with no title to ask by', async () => {
		const { d, calls } = deps();
		expect(await switchShow(d, request({ to: ref('4013', null) }))).toBe('failed');
		expect(calls).toEqual([]);
	});

	it("names the card's row on the play and its watch, as the session's later episodes do", async () => {
		// The switch is the card's session going on as the pick: its watch
		// lands on the pick's own listing, and the backend notes beside
		// that row the card it came from, so Home's card for the pick
		// stands for the line the user named, and keeps its pill.
		const { d } = deps();
		await switchShow(d, request());
		const resolved = vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs;
		const recorded = vi.mocked(d.record).mock.calls[0][0] as PlayArgs;
		expect(resolved.card_row).toBe(CARD);
		expect(recorded.card_row).toBe(CARD);
		// Still no guess: the show is the user's pick.
		expect(recorded.guess_row).toBeUndefined();
	});

	it('names no card on the play of a switch made from no card', async () => {
		const { d } = deps();
		await switchShow(d, request({ row: null }));
		const resolved = vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs;
		expect(resolved.card_row).toBeUndefined();
	});

	it('tells no session about a switch made from no card', async () => {
		const { d } = deps();
		await switchShow(d, request({ row: null }));
		expect(d.noteSwitch).not.toHaveBeenCalled();
		expect(d.open).toHaveBeenCalledWith(RIGHT.id, SESSION, 2, null);
	});

	it('follows the episode the session says it plays, for the record, the point and the player', async () => {
		// The resolve may name the episode by the number it has now: a
		// recap renumbered from 24.5 to 12.5.
		const renumbered = { ...SESSION, episode: '12.5' };
		const { d } = deps({
			resolve: vi.fn(async () => renumbered),
			played: vi.fn(() => 12.5)
		});
		await switchShow(d, request({ episode: 24.5 }));
		expect(d.played).toHaveBeenCalledWith(RIGHT.id, renumbered, 24.5);
		expect((vi.mocked(d.record).mock.calls[0][0] as PlayArgs).episode).toBe('12.5');
		// The trackers hear the episode played too.
		expect(vi.mocked(d.record).mock.calls[0][2]).toBe(12.5);
		expect(d.carry).toHaveBeenCalledWith(RIGHT.id, 12.5, 14.5);
		expect(d.open).toHaveBeenCalledWith(RIGHT.id, renumbered, 12.5, CARD);
	});

	it('marks the watch under the tag the session names, as it wrote it', async () => {
		// The backend keeps a play that landed on another tag under that
		// tag, written as the session names it, and the mark reads the
		// watch back by it: "12.50" read back as a number would find no row.
		const { d } = deps({
			resolve: vi.fn(async () => ({ ...SESSION, episode: '12.50' })),
			played: vi.fn(() => 12.5)
		});
		await switchShow(d, request({ episode: 13 }));
		expect((vi.mocked(d.record).mock.calls[0][0] as PlayArgs).episode).toBe('12.50');
		expect(vi.mocked(d.record).mock.calls[0][2]).toBe(12.5);
	});

	it('keeps the playback speed for the next player', async () => {
		const { d } = deps();
		await switchShow(d, request({ rate: 1.5 }));
		expect(d.carryRate).toHaveBeenCalledWith(RIGHT.id, 1.5);
	});

	it('fails when the player cannot be opened on the stream, and leaves nothing behind', async () => {
		const { d, calls } = deps({
			open: vi.fn(async () => {
				calls.push('open');
				return false;
			})
		});
		expect(await switchShow(d, request())).toBe('failed');
		// No watch of a show that never played, and nothing left for a
		// later page to take.
		expect(d.record).not.toHaveBeenCalled();
		expect(calls.at(-1)).toBe('forget');
		expect(d.forget).toHaveBeenCalledWith(RIGHT.id, CARD);
	});

	it('fails, leaving nothing behind, when opening the player throws before it navigates', async () => {
		const { d } = deps({
			open: vi.fn(() => {
				throw new Error('no route');
			})
		});
		expect(await switchShow(d, request())).toBe('failed');
		expect(d.record).not.toHaveBeenCalled();
		expect(d.forget).toHaveBeenCalledWith(RIGHT.id, CARD);
	});

	it('has switched once the player opened, whatever recording the watch does', async () => {
		const { d } = deps({
			record: vi.fn(() => {
				throw new Error('record refused');
			})
		});
		expect(await switchShow(d, request())).toBe('switched');
		expect(d.forget).not.toHaveBeenCalled();
	});

	it('carries over exactly the episode and point it was asked for', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.integer({ min: 1, max: 2000 }),
				fc.double({ min: 0, max: 10_000, noNaN: true }),
				async (episode, at) => {
					const { d } = deps();
					await switchShow(d, request({ episode, at }));
					expect(d.carry).toHaveBeenCalledWith(RIGHT.id, episode, at);
					expect((vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs).episode).toBe(String(episode));
				}
			)
		);
	});

	it('opens the pick where the viewer left it when the backend says it is further along, carrying no point', async () => {
		// The pick's own row is at episode 6, watched through: Continue
		// goes on to 7, past the card's episode 2.
		const { d, calls } = deps({ plan: vi.fn(async () => ({ episode: 7 })) });
		expect(await switchShow(d, request())).toBe('switched');
		// Asked in the audio and copy the pick's play names.
		expect(d.plan).toHaveBeenCalledWith(RIGHT, 2, { mode: 'sub', version: undefined });
		const resolved = vi.mocked(d.resolve).mock.calls[0][0] as PlayArgs;
		expect(resolved.episode).toBe('7');
		expect(d.open).toHaveBeenCalledWith(RIGHT.id, SESSION, 7, CARD);
		expect(d.record).toHaveBeenCalledWith(expect.objectContaining({ episode: '7' }), SESSION, 7);
		// The point playback stood at is the card's episode's: none is
		// carried, and the pick's player starts as Continue would: a place
		// it kept inside a file is looked for first, as Continue looks.
		expect(d.carry).not.toHaveBeenCalled();
		expect(d.openInside).toHaveBeenCalledWith(RIGHT.id, 7, { resume: { episode: 7 } });
		expect(calls).toEqual(['inside', 'resolve', 'note', 'open', 'record']);
	});

	it("keeps the card's episode and point when the pick is not further along", async () => {
		const { d } = deps({ plan: vi.fn(async () => ({ episode: null })) });
		await switchShow(d, request());
		expect((vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs).episode).toBe('2');
		// A file that holds only its own episode: no later place asked.
		expect((vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs).place).toBeUndefined();
		expect(d.carry).toHaveBeenCalledWith(RIGHT.id, 2, 14.5);
		expect(d.openInside).not.toHaveBeenCalled();
	});

	it('asks where the pick stands in the audio and copy its play names', async () => {
		const { d } = deps();
		await switchShow(d, request({ mode: 'dub', version: 'uncensored' }));
		expect(d.plan).toHaveBeenCalledWith(RIGHT, 2, { mode: 'dub', version: 'uncensored' });
	});

	describe('across a file that holds two episodes', () => {
		// The pick's sources keep episode 1's file as holding 2 too, 2
		// beginning 1440 s in, and a place in 2 opens in that file.
		const OPENS = { episode: 1, at: 1440 };

		it("opens the pick's own place in that file, keeping it as Continue does", async () => {
			// The pick's row is at 2, left part-way: Continue opens the file
			// of 1 where 2 begins, and keeps the place before it asks for the
			// stream, as its play does.
			const { d, calls } = deps({
				plan: vi.fn(async () => ({ episode: 2, opens: OPENS })),
				openInside: vi.fn(() => {
					calls.push('inside');
					return 2;
				})
			});
			expect(await switchShow(d, request({ episode: 1 }))).toBe('switched');
			const asked = vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs;
			expect(asked.episode).toBe('1');
			// The later episode whose place it opens, which the backend plays
			// instead when the file served holds 1 alone.
			expect(asked.place).toBe(2);
			expect(d.openInside).toHaveBeenCalledWith(RIGHT.id, 2, {
				resume: { episode: 1 },
				resume_at: 1440
			});
			expect(d.carry).not.toHaveBeenCalled();
			expect(d.open).toHaveBeenCalledWith(RIGHT.id, SESSION, 1, CARD);
			expect(calls).toEqual(['inside', 'resolve', 'note', 'open', 'record']);
		});

		it("opens the pick's own point kept inside its episode's file at the later episode, as Continue does", async () => {
			// The pick's row is at 3, whose file holds 4 too, and its point
			// was kept past where 4 begins: the backend names 3 with no file,
			// and Continue asks 3's play with 4 beside it.
			const { d } = deps({
				plan: vi.fn(async () => ({ episode: 3 })),
				openInside: vi.fn(() => 4)
			});
			expect(await switchShow(d, request({ episode: 1 }))).toBe('switched');
			expect(d.openInside).toHaveBeenCalledWith(RIGHT.id, 3, { resume: { episode: 3 } });
			const asked = vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs;
			expect(asked.episode).toBe('3');
			expect(asked.place).toBe(4);
		});

		it("asks the pick's own episode alone when no place is kept inside a file", async () => {
			const { d } = deps({ plan: vi.fn(async () => ({ episode: 3 })) });
			await switchShow(d, request({ episode: 1 }));
			const asked = vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs;
			expect(asked.episode).toBe('3');
			expect(asked.place).toBeUndefined();
		});

		it("carries the card's point into the pick's file that holds the card's episode", async () => {
			const { d } = deps({ plan: vi.fn(async () => ({ episode: null, opens: OPENS })) });
			expect(await switchShow(d, request({ episode: 2, at: 74 }))).toBe('switched');
			const asked = vi.mocked(d.resolve).mock.calls[0][0] as PlayStreamArgs;
			expect(asked.episode).toBe('1');
			expect(asked.place).toBe(2);
			// The point is 74 s into 2, which begins 1440 s into the file.
			expect(d.carry).toHaveBeenCalledWith(RIGHT.id, 1, 1514, { last: 2, split: 1440 });
			expect(d.openInside).not.toHaveBeenCalled();
			expect(d.open).toHaveBeenCalledWith(RIGHT.id, SESSION, 1, CARD);
		});

		it('opens the later episode when its play answers with it instead', async () => {
			// The file served holds 1 alone: the backend played 2.
			const { d } = deps({
				plan: vi.fn(async () => ({ episode: null, opens: OPENS })),
				resolve: vi.fn(async () => ({ ...SESSION, episode: '2' })),
				played: vi.fn(() => 2)
			});
			await switchShow(d, request({ episode: 2, at: 74 }));
			expect(d.carry).toHaveBeenCalledWith(RIGHT.id, 1, 1514, { last: 2, split: 1440 });
			expect(d.open).toHaveBeenCalledWith(RIGHT.id, { ...SESSION, episode: '2' }, 2, CARD);
			expect(d.record).toHaveBeenCalledWith(
				expect.objectContaining({ episode: '2' }),
				{ ...SESSION, episode: '2' },
				2
			);
			// The place's own episode was played, not 1 under a new number:
			// what the pick keeps for 1, its own progress there, stays at 1.
			expect(d.played).toHaveBeenCalledWith(RIGHT.id, { ...SESSION, episode: '2' }, 2);
		});

		it("follows the file's first episode when its play serves the file", async () => {
			const { d } = deps({ plan: vi.fn(async () => ({ episode: null, opens: OPENS })) });
			await switchShow(d, request({ episode: 2, at: 74 }));
			expect(d.played).toHaveBeenCalledWith(RIGHT.id, SESSION, 1);
		});

		it("keeps the pick's own place as Continue does, even when the stream cannot be had", async () => {
			// Continue keeps the place before it asks for the stream, so a
			// failed play leaves it kept: the same place, in the form the
			// file's play reads. The card's point is carried to no player.
			const { d } = deps({
				plan: vi.fn(async () => ({ episode: 2, opens: OPENS })),
				resolve: vi.fn(async () => Promise.reject(new Error('no stream')))
			});
			expect(await switchShow(d, request({ episode: 1 }))).toBe('failed');
			expect(d.openInside).toHaveBeenCalledTimes(1);
			expect(d.carry).not.toHaveBeenCalled();
		});

		it("carries nothing of the card's point when the stream cannot be had", async () => {
			const { d } = deps({
				plan: vi.fn(async () => ({ episode: null, opens: OPENS })),
				resolve: vi.fn(async () => Promise.reject(new Error('no stream')))
			});
			expect(await switchShow(d, request({ episode: 2 }))).toBe('failed');
			expect(d.openInside).not.toHaveBeenCalled();
			expect(d.carry).not.toHaveBeenCalled();
		});
	});

	it('fails, asking for no stream, when where the pick stands cannot be read', async () => {
		// A switch that cannot tell must not take the pick back.
		const { d, calls } = deps({ plan: vi.fn(async () => Promise.reject(new Error('down'))) });
		expect(await switchShow(d, request())).toBe('failed');
		expect(calls).toEqual([]);
	});

	it('abandons when where the pick stands cannot be read once the viewer left', async () => {
		const { d } = deps({
			plan: vi.fn(async () => Promise.reject(new Error('down'))),
			isCurrent: () => false
		});
		expect(await switchShow(d, request())).toBe('abandoned');
	});
});
