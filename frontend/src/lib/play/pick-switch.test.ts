// "Switch to it now": the lifecycle around the switch on the player.

import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KitsuAnimeRef } from '$lib/api';
import type { AudioMode } from './audio-choice';
import type { SwitchOutcome, SwitchRequest } from './switch-show';
import { switchToPick, type Pick, type PickSwitchDeps } from './pick-switch';

const PICK: Pick = {
	id: '4013',
	title: 'JoJo no Kimyou na Bouken: Adventure',
	show: { id: '4013', canonical_title: 'JoJo no Kimyou na Bouken: Adventure' } as KitsuAnimeRef
};

interface World {
	deps: PickSwitchDeps;
	busy: boolean;
	busyLog: boolean[];
	carried: { showId: string; audio: AudioMode } | null;
	requests: SwitchRequest[];
	log: string[];
}

function world(
	over: Partial<PickSwitchDeps> = {},
	outcome: SwitchOutcome | (() => Promise<SwitchOutcome>) = 'switched'
): World {
	const w: World = {
		busy: false,
		busyLog: [],
		carried: null,
		requests: [],
		log: [],
		deps: undefined as unknown as PickSwitchDeps
	};
	w.deps = {
		busy: () => w.busy,
		setBusy: (b) => {
			w.busy = b;
			w.busyLog.push(b);
		},
		playback: () => ({ at: 74, rate: 1.5 }),
		hold: () => {
			w.log.push('pause');
			return (play) => w.log.push(play ? 'resume' : 'let go');
		},
		storedAudio: () => undefined,
		knownAudio: () => 'dub',
		carryAudio: (showId, audio) => {
			w.carried = { showId, audio };
		},
		takeAudio: () => {
			w.carried = null;
		},
		choices: () => ({ version: 'uncensored', caption: 'en' }),
		episode: () => 2,
		row: () => 'listing:jojos-bizarre-adventure-2000-5182',
		claim: () => () => true,
		run: async (req) => {
			w.requests.push(req);
			// The audio is carried while the switch runs.
			w.log.push(`run:${w.carried?.audio ?? 'none'}:${w.busy}`);
			return typeof outcome === 'function' ? outcome() : outcome;
		},
		failed: (p) => w.log.push(`failed:${p.id}`),
		...over
	};
	return w;
}

/** console.error, silenced and watched: the switch logs what threw. */
const errors = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('switchToPick', () => {
	afterEach(() => vi.restoreAllMocks());

	it('does nothing with no pick, or while the lock is held', async () => {
		const w = world();
		expect(await switchToPick(null, w.deps)).toBe('skipped');
		w.busy = true;
		expect(await switchToPick(PICK, w.deps)).toBe('skipped');
		expect(w.log).toEqual([]);
		expect(w.requests).toEqual([]);
	});

	it('pauses, carries the audio, holds the lock while it runs, and asks for the same episode and point', async () => {
		const w = world();
		expect(await switchToPick(PICK, w.deps)).toBe('switched');
		// The pick's player has the screen: the hold lets go, playing nothing.
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.requests).toEqual([
			{
				to: PICK.show,
				episode: 2,
				at: 74,
				row: 'listing:jojos-bizarre-adventure-2000-5182',
				mode: 'dub',
				version: 'uncensored',
				caption: 'en',
				rate: 1.5
			}
		]);
		expect(w.busyLog).toEqual([true, false]);
		// Taken by the pick's player as it mounts, or back by the switch:
		// none is left.
		expect(w.carried).toBeNull();
	});

	it('asks for the episode and point the moment is in, in a file that holds a later episode too', async () => {
		// The file on screen holds episodes 1 and 2, 2 beginning 1440 s in,
		// and playback stands 60 s into 2.
		const w = world({
			episode: () => 1,
			playback: () => ({ at: 1500, rate: 1 }),
			served: () => ({ covers: 2, split: 1440 })
		});
		await switchToPick(PICK, w.deps);
		expect(w.requests[0]).toMatchObject({ episode: 2, at: 60 });
	});

	it('asks for the episode playing in such a file while the moment is before the later one', async () => {
		const w = world({
			episode: () => 1,
			playback: () => ({ at: 600, rate: 1 }),
			served: () => ({ covers: 2, split: 1440 })
		});
		await switchToPick(PICK, w.deps);
		expect(w.requests[0]).toMatchObject({ episode: 1, at: 600 });
	});

	it('asks from the place it is handed, the one the picker opened at, whatever playback says now', async () => {
		const w = world({
			episode: () => 1,
			playback: () => ({ at: 1400, rate: 1 }),
			served: () => ({ covers: 2, split: 1440 })
		});
		await switchToPick(PICK, w.deps, { episode: 2, seconds: 60 });
		expect(w.requests[0]).toMatchObject({ episode: 2, at: 60 });
	});

	it("plays the pick in its own stored audio, else the session's", async () => {
		const w = world({ storedAudio: (id) => (id === PICK.id ? 'sub' : undefined) });
		await switchToPick(PICK, w.deps);
		expect(w.requests[0].mode).toBe('sub');
		expect(w.log).toContain('run:sub:true');
	});

	it('plays in Sub when no audio is known, and hands none on for a choice (every case)', async () => {
		for (const own of ['sub', 'dub', undefined] as const) {
			for (const known of ['sub', 'dub', null] as const) {
				const w = world({ storedAudio: () => own, knownAudio: () => known });
				expect(await switchToPick(PICK, w.deps)).toBe('switched');
				expect(w.requests[0].mode).toBe(own ?? known ?? 'sub');
				expect(w.log).toContain(`run:${own ?? known ?? 'none'}:true`);
				expect(w.carried).toBeNull();
			}
		}
	});

	it('asks for the captions remembered for a play of the pick in the audio it plays in (every case)', async () => {
		for (const own of ['sub', 'dub', undefined] as const) {
			for (const known of ['sub', 'dub', null] as const) {
				const asked: [string, string][] = [];
				const w = world({
					storedAudio: () => own,
					knownAudio: () => known,
					choices: (showId, mode) => {
						asked.push([showId, mode]);
						return { caption: `${mode}-choice` };
					}
				});
				await switchToPick(PICK, w.deps);
				const mode = own ?? known ?? 'sub';
				expect(asked).toEqual([[PICK.id, mode]]);
				expect(w.requests[0].caption).toBe(`${mode}-choice`);
			}
		}
	});

	it('says a failed switch failed, releases the episode on screen to play on, and leaves nothing carried', async () => {
		// The hold plays only what was playing or started meanwhile
		// ($lib/play/hold-playback).
		const w = world({}, 'failed');
		expect(await switchToPick(PICK, w.deps)).toBe('failed');
		expect(w.log).toEqual(['pause', 'run:dub:true', `failed:${PICK.id}`, 'resume']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
	});

	it.each([
		['the stored audio', 'storedAudio', []],
		['carrying the audio', 'carryAudio', []],
		['the remembered choices', 'choices', []],
		['the card row', 'row', []],
		['the claim', 'claim', [true, false]]
	] as const)(
		'says the switch failed and lets go of the episode on screen to go on as it was, the lock free and nothing carried, when %s throws before the switch, logged once',
		async (_what, step, busyLog) => {
			// The player holds no promise of the switch: nothing escapes.
			const logged = errors();
			// Defensive: the steps before the switch read and write the
			// page's own stores, none known to throw today; one that did
			// must not leave the element held for the life of the page.
			let claims = 0;
			const w = world({
				claim: () => {
					claims += 1;
					if (step === 'claim') throw new Error('refused');
					return () => true;
				}
			});
			if (step !== 'claim') {
				w.deps[step] = () => {
					throw new Error('refused');
				};
			}
			await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
			// Nothing switched and the viewer is still on the player.
			expect(w.log).toEqual(['pause', `failed:${PICK.id}`, 'resume']);
			expect(w.busy).toBe(false);
			expect(w.carried).toBeNull();
			expect(w.requests).toEqual([]);
			expect(logged).toHaveBeenCalledTimes(1);
			expect(String(logged.mock.calls[0][1])).toContain('refused');
			// The audio, the choices and the row are read before the lock is
			// taken and the player claimed: one that threw neither starts the
			// switch's band nor outdates the play holding the player. When
			// the claim itself throws, it was asked for once; otherwise not
			// at all.
			expect(w.busyLog).toEqual(busyLog);
			expect(claims).toBe(step === 'claim' ? 1 : 0);
		}
	);

	it('frees the lock when taking it throws partway, and says so', async () => {
		// Taking the lock runs the page's own effects after the flag is
		// set; one that threw must not leave the next switch turned away.
		const logged = errors();
		const w = world();
		const take = w.deps.setBusy;
		w.deps.setBusy = (b) => {
			take(b);
			if (b) throw new Error('refused');
		};
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.log).toEqual(['pause', `failed:${PICK.id}`, 'resume']);
		expect(w.busy).toBe(false);
		expect(w.carried).toBeNull();
		expect(w.requests).toEqual([]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says the switch failed, holding nothing, when reading where playback stands throws', async () => {
		const logged = errors();
		const w = world({
			playback: () => {
				throw new Error('refused');
			}
		});
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		// Nothing was held, carried or locked.
		expect(w.log).toEqual([`failed:${PICK.id}`]);
		expect(w.busyLog).toEqual([]);
		expect(w.carried).toBeNull();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('lets go playing nothing, and says nothing, when tidying up after a switch that played throws', async () => {
		const logged = errors();
		const w = world({
			takeAudio: () => {
				throw new Error('refused');
			}
		});
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('switched');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing and plays nothing on for a switch the viewer left, when tidying up after it throws', async () => {
		const logged = errors();
		const w = world(
			{
				takeAudio: () => {
					throw new Error('refused');
				}
			},
			'abandoned'
		);
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says a failed switch failed and releases the episode on screen to play on when tidying up after it throws', async () => {
		const logged = errors();
		const w = world(
			{
				takeAudio: () => {
					throw new Error('refused');
				}
			},
			'failed'
		);
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.log).toEqual(['pause', 'run:dub:true', `failed:${PICK.id}`, 'resume']);
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('releases the episode on screen to play on when saying a switch failed throws, said once, logged once', async () => {
		const logged = errors();
		let said = 0;
		const w = world(
			{
				failed: () => {
					said += 1;
					throw new Error('refused');
				}
			},
			'failed'
		);
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'resume']);
		expect(said).toBe(1);
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says it failed once when saying a switch that threw before it ran failed throws', async () => {
		const logged = errors();
		let said = 0;
		const w = world({
			storedAudio: () => {
				throw new Error('refused');
			},
			failed: () => {
				said += 1;
				throw new Error('refused again');
			}
		});
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(said).toBe(1);
		expect(w.log).toEqual(['pause', 'resume']);
		// Both throws, on one line.
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0].map(String).join(' ')).toContain('refused again');
	});

	it('leaves nothing carried when carrying the audio throws once it was written', async () => {
		const logged = errors();
		const w = world();
		w.deps.carryAudio = (showId, audio) => {
			w.carried = { showId, audio };
			throw new Error('refused');
		};
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.carried).toBeNull();
		expect(w.log).toEqual(['pause', `failed:${PICK.id}`, 'resume']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing and resumes nothing once the viewer left', async () => {
		const w = world({}, 'abandoned');
		expect(await switchToPick(PICK, w.deps)).toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
	});

	it('treats a switch that threw as failed: says so, releases the episode on screen to play on, leaves nothing carried and frees the lock', async () => {
		// Defensive: none of the switch's effects is known to throw today
		// (switch-show.ts catches what its own steps can), but a switch
		// that rejected must not leave the page paused and locked.
		const w = world({}, async () => {
			throw new Error('storage refused');
		});
		expect(await switchToPick(PICK, w.deps)).toBe('failed');
		expect(w.log).toEqual(['pause', 'run:dub:true', `failed:${PICK.id}`, 'resume']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
		// And the next click switches again.
		w.deps.run = async () => 'switched';
		expect(await switchToPick(PICK, w.deps)).toBe('switched');
	});

	it('says nothing and resumes nothing for a switch that threw once the viewer left', async () => {
		// A failure said on the page the viewer went to would be about a
		// player they are no longer on.
		let here = true;
		const w = world({ claim: () => () => here }, async () => {
			here = false;
			throw new Error('storage refused');
		});
		expect(await switchToPick(PICK, w.deps)).toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
	});

	it('treats a switch that threw as abandoned when asking whether the viewer is still on the player throws too', async () => {
		// Not known to happen: the claim reads the page's own state. If it
		// did, whether the viewer is still there is unknown, and the old
		// episode is not played again under them.
		const w = world(
			{
				claim: () => () => {
					throw new Error('claim refused');
				}
			},
			async () => {
				throw new Error('storage refused');
			}
		);
		expect(await switchToPick(PICK, w.deps)).toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true', 'let go']);
		expect(w.busy).toBe(false);
		expect(w.carried).toBeNull();
	});

	it('claims the player once, as the switch runs, and hands the switch that claim', async () => {
		const claims: Array<() => boolean> = [];
		const seen: Array<() => boolean> = [];
		const w = world({
			claim: () => {
				const c = () => true;
				claims.push(c);
				return c;
			},
			run: async (_req, here) => {
				seen.push(here);
				return 'switched';
			}
		});
		w.busy = true;
		await switchToPick(PICK, w.deps);
		// A click the lock turns away claims nothing: that would outdate
		// the play holding it.
		expect(claims).toEqual([]);
		w.busy = false;
		await switchToPick(PICK, w.deps);
		expect(claims.length).toBe(1);
		expect(seen).toEqual(claims);
	});

	it('takes one switch at a time', async () => {
		let release!: (o: SwitchOutcome) => void;
		const w = world({}, () => new Promise<SwitchOutcome>((r) => (release = r)));
		const first = switchToPick(PICK, w.deps);
		await vi.waitFor(() => expect(w.requests.length).toBe(1));
		expect(await switchToPick(PICK, w.deps)).toBe('skipped');
		release('switched');
		expect(await first).toBe('switched');
		expect(w.requests.length).toBe(1);
	});
});
