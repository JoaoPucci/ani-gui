// What the play page asks the backend about the show picked for a
// card, for "Switch to it now": the card's row, the episode playing,
// the pick's cap as Continue reads it, its episodes left part-way, and
// the audio and copy its play names.

import { describe, expect, it, vi } from 'vitest';
import type { AiringStatus, KitsuAnimeRef, SwitchEpisode, SwitchEpisodeRequest } from '$lib/api';
import fc from 'fast-check';
import { switchAudioOf, switchEpisodeAsk, type SwitchAudioPage } from './switch-plan';

const pick = (episode_count: number | null) => ({ id: '8063', episode_count }) as KitsuAnimeRef;
const airing = (aired: number | null) =>
	({ aired, next_episode: null, next_airing_at: null, upcoming: [] }) as AiringStatus;

/** The sub, no copy named: the numbered one. */
const SUB = { mode: 'sub' };

function deps(over: Partial<Parameters<typeof switchEpisodeAsk>[0]> = {}) {
	return {
		ask: vi.fn(async (r: SwitchEpisodeRequest) => ({ episode: r.episode + 5 }) as SwitchEpisode),
		airing: vi.fn(async () => airing(null)),
		kept: vi.fn(() => [6]),
		...over
	};
}

describe('switchEpisodeAsk', () => {
	it("asks with the card's row, the episode playing and the pick's part-way episodes", async () => {
		const d = deps();
		expect(await switchEpisodeAsk(d, pick(48), 2, 'listing:card-1', SUB)).toEqual({ episode: 7 });
		expect(d.ask).toHaveBeenCalledWith({
			pick: '8063',
			card: 'listing:card-1',
			episode: 2,
			episode_count: 48,
			part_way: [6],
			mode: 'sub'
		});
		expect(d.kept).toHaveBeenCalledWith('8063');
	});

	it('asks in the audio and copy the pick plays, and answers the file a place opens in', async () => {
		// With the video sources on, a place inside a file that holds two
		// episodes opens in that file: the answer says which and where.
		const opens = { episode: 1, at: 1440 };
		const d = deps({ ask: vi.fn(async () => ({ episode: 2, opens })) });
		const answer = await switchEpisodeAsk(d, pick(48), 1, 'listing:card-1', {
			mode: 'dub',
			version: 'uncensored'
		});
		expect(answer).toEqual({ episode: 2, opens });
		expect(d.ask).toHaveBeenCalledWith(
			expect.objectContaining({ mode: 'dub', version: 'uncensored' })
		);
	});

	it('caps the pick at the episodes aired, as Continue does for a show still airing', async () => {
		// Six aired of twelve, watched through six: Continue replays six.
		const d = deps({ airing: vi.fn(async () => airing(6)) });
		await switchEpisodeAsk(d, pick(12), 2, 'listing:card-1', SUB);
		expect(vi.mocked(d.ask).mock.calls[0][0].episode_count).toBe(6);
		const unknown = deps({ airing: vi.fn(async () => airing(5)) });
		await switchEpisodeAsk(unknown, pick(null), 2, 'listing:card-1', SUB);
		expect(vi.mocked(unknown.ask).mock.calls[0][0].episode_count).toBe(5);
	});

	it("keeps Kitsu's count when the airing cannot be read", async () => {
		const d = deps({ airing: vi.fn(async () => Promise.reject(new Error('down'))) });
		await switchEpisodeAsk(d, pick(12), 2, 'listing:card-1', SUB);
		expect(vi.mocked(d.ask).mock.calls[0][0].episode_count).toBe(12);
	});

	it("answers the card's episode for a session no card opened, asking nothing", async () => {
		const d = deps();
		expect(await switchEpisodeAsk(d, pick(12), 2, null, SUB)).toEqual({ episode: null });
		expect(d.ask).not.toHaveBeenCalled();
	});

	it('rejects when the backend cannot answer', async () => {
		const d = deps({ ask: vi.fn(async () => Promise.reject(new Error('down'))) });
		await expect(switchEpisodeAsk(d, pick(12), 2, 'listing:card-1', SUB)).rejects.toThrow('down');
	});
});

describe('switchAudioOf', () => {
	const page = (over: Partial<SwitchAudioPage> = {}): SwitchAudioPage => ({
		audio: 'sub',
		storedAudio: () => undefined,
		storedChoice: () => undefined,
		copyOf: (_show, _mode, chosen) => chosen,
		...over
	});

	it("plays in the switch's own audio and copy once it is planned", () => {
		const remembered = page({ storedAudio: () => 'sub', storedChoice: () => 'censored' });
		expect(switchAudioOf('8', { mode: 'dub', version: 'uncensored' }, remembered)).toEqual({
			mode: 'dub',
			version: 'uncensored'
		});
	});

	it("previews in the pick's remembered audio and copy, else the page's audio", () => {
		expect(
			switchAudioOf('8', undefined, page({ storedAudio: () => 'dub', storedChoice: () => 'tv' }))
		).toEqual({ mode: 'dub', version: 'tv' });
		expect(switchAudioOf('8', undefined, page({ audio: 'dub' }))).toEqual({ mode: 'dub' });
	});

	it("does not fall back to the pick's remembered copy for a planned switch that names none", () => {
		const copyOf = vi.fn((_show: string, _mode: string, chosen: string | undefined) => chosen);
		expect(switchAudioOf('8', { mode: 'sub' }, page({ storedChoice: () => 'tv', copyOf }))).toEqual(
			{ mode: 'sub' }
		);
		expect(copyOf).toHaveBeenCalledWith('8', 'sub', undefined);
	});

	it('names the copy the served-copy rule gives for the audio played, and leaves an empty one off (property)', () => {
		fc.assert(
			fc.property(
				fc.option(
					fc.record({
						mode: fc.constantFrom('sub', 'dub'),
						version: fc.option(fc.string(), { nil: undefined })
					}),
					{ nil: undefined }
				),
				fc.option(fc.constantFrom('sub', 'dub'), { nil: undefined }),
				fc.constantFrom('sub', 'dub'),
				fc.option(fc.string(), { nil: undefined }),
				(as, stored, audio, served) => {
					const asked: unknown[] = [];
					const got = switchAudioOf(
						'8',
						as,
						page({
							audio,
							storedAudio: () => stored,
							copyOf: (...args) => {
								asked.push(args);
								return served;
							}
						})
					);
					const mode = as?.mode ?? stored ?? audio;
					expect(got.mode).toBe(mode);
					expect(asked).toEqual([['8', mode, as ? as.version : undefined]]);
					expect(got.version).toBe(served ? served : undefined);
					expect('version' in got).toBe(Boolean(served));
				}
			)
		);
	});
});
