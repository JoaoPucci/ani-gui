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
	outcome: SwitchOutcome | (() => Promise<SwitchOutcome>) = 'switched',
	playing = true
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
		playback: () => ({ at: 74, playing, rate: 1.5 }),
		pause: () => w.log.push('pause'),
		resume: () => w.log.push('resume'),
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
		row: () => 'hianime:jojos-bizarre-adventure-2000-5182',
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

describe('switchToPick', () => {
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
		expect(w.log).toEqual(['pause', 'run:dub:true']);
		expect(w.requests).toEqual([
			{
				to: PICK.show,
				episode: 2,
				at: 74,
				row: 'hianime:jojos-bizarre-adventure-2000-5182',
				mode: 'dub',
				version: 'uncensored',
				caption: 'en',
				rate: 1.5
			}
		]);
		expect(w.busyLog).toEqual([true, false]);
		// The pick's player took the audio as it mounted: none is left.
		expect(w.carried).toBeNull();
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

	it('says a failed switch failed, plays the episode on again if it was playing, and leaves nothing carried', async () => {
		const w = world({}, 'failed', true);
		expect(await switchToPick(PICK, w.deps)).toBe('failed');
		expect(w.log).toEqual(['pause', 'run:dub:true', `failed:${PICK.id}`, 'resume']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
	});

	it('leaves a paused episode paused when its switch fails', async () => {
		const w = world({}, 'failed', false);
		await switchToPick(PICK, w.deps);
		expect(w.log).not.toContain('resume');
		expect(w.log).toContain(`failed:${PICK.id}`);
	});

	it('says nothing and resumes nothing once the viewer left', async () => {
		const w = world({}, 'abandoned', true);
		expect(await switchToPick(PICK, w.deps)).toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
	});

	it('treats a switch that threw as failed: says so, plays on, leaves nothing carried and frees the lock', async () => {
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
		expect(w.log).toEqual(['pause', 'run:dub:true']);
		expect(w.carried).toBeNull();
		expect(w.busy).toBe(false);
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

// The player starts the switch without holding its promise. A step
// around the switch that throws — one the switch's own catch does not
// cover — must still free the lock, leave nothing carried, say the
// switch failed while the viewer is on it and play on, logged once.
describe('switchToPick, a step around the switch that throws', () => {
	const boom = new Error('boom');
	const throws = () => {
		throw boom;
	};
	afterEach(() => vi.restoreAllMocks());

	it('settles when claiming the player throws: frees the lock, says so, plays on', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = world({ claim: throws });
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.busy).toBe(false);
		expect(w.carried).toBeNull();
		expect(w.log).toEqual(['pause', `failed:${PICK.id}`, 'resume']);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(boom);
	});

	it('frees the lock when handing the audio back throws, and a switch that went through says nothing', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = world({ takeAudio: throws });
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('switched');
		expect(w.busy).toBe(false);
		expect(w.log).toEqual(['pause', 'run:dub:true']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says a failed switch failed and plays on when handing the audio back throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = world({ takeAudio: throws }, 'failed');
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.busy).toBe(false);
		expect(w.log).toEqual(['pause', 'run:dub:true', `failed:${PICK.id}`, 'resume']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says so and plays on when reading the stored audio throws, the lock never taken', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = world({ storedAudio: throws });
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(w.busyLog).toEqual([]);
		expect(w.log).toEqual(['pause', `failed:${PICK.id}`, 'resume']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing and plays nothing on for a switch the viewer left, when a step after it throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const w = world({ takeAudio: throws }, 'abandoned');
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('abandoned');
		expect(w.log).toEqual(['pause', 'run:dub:true']);
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says it failed once when saying so throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		let said = 0;
		const w = world(
			{
				failed: () => {
					said += 1;
					throw boom;
				}
			},
			'failed'
		);
		await expect(switchToPick(PICK, w.deps)).resolves.toBe('failed');
		expect(said).toBe(1);
		// The episode on screen still plays on.
		expect(w.log).toContain('resume');
		expect(w.busy).toBe(false);
		expect(logged).toHaveBeenCalledTimes(1);
	});
});
