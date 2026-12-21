import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { runEpisodeSwitch, type EpisodeSwitch, type EpisodeSwitchPage } from './episode-switch';

afterEach(() => vi.restoreAllMocks());

/** A page that records what the switch and its settle did to it, in
 *  order. The stream on screen carries `error` until it is taken. */
function page(error: string | null = 'the stream broke') {
	const did: string[] = [];
	const shown: { episode: number; message: string }[] = [];
	const state = { error, busy: false };
	const p: EpisodeSwitchPage = {
		hold: (episode) => {
			did.push(`hold ${episode}`);
			state.busy = true;
		},
		letGo: () => {
			did.push('letGo');
			state.busy = false;
		},
		takeError: () => {
			did.push('takeError');
			const taken = state.error;
			state.error = null;
			return taken;
		},
		putBackError: (e) => {
			did.push('putBack');
			state.error ??= e;
		},
		showFailure: (episode, message) => {
			did.push('showFailure');
			shown.push({ episode, message });
		},
		word: (thrown) => `worded: ${(thrown as Error).message}`
	};
	return { p, did, shown, state };
}

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('runEpisodeSwitch — a switch that settles itself', () => {
	it('holds the lock, takes the error, and lets the lock go once the body is done', async () => {
		const logged = quiet();
		const { p, did, state } = page();
		await runEpisodeSwitch(
			4,
			async (sw) => {
				sw.hold(() => true);
				sw.landed(true);
			},
			p
		);
		expect(did).toEqual(['hold 4', 'takeError', 'letGo']);
		expect(state).toEqual({ error: null, busy: false });
		expect(logged).not.toHaveBeenCalled();
	});

	it('does not touch the lock when the body declines before holding it', async () => {
		const { p, did } = page();
		await runEpisodeSwitch(4, async () => {}, p);
		expect(did).toEqual([]);
	});

	it('a failed play shows its failure and puts the error back', async () => {
		const { p, shown, state } = page();
		await runEpisodeSwitch(
			2,
			async (sw) => {
				sw.hold(() => true);
				sw.failed('the source is down');
			},
			p
		);
		expect(shown).toEqual([{ episode: 2, message: 'the source is down' }]);
		expect(state).toEqual({ error: 'the stream broke', busy: false });
	});

	it('a switch that replaced nothing puts the error back while the viewer is here', async () => {
		const { p, state } = page();
		await runEpisodeSwitch(
			2,
			async (sw) => {
				sw.hold(() => true);
				sw.landed(false);
				sw.unreplaced();
			},
			p
		);
		expect(state.error).toBe('the stream broke');
	});

	it('leaves the error off once the viewer left', async () => {
		const { p, did } = page();
		await runEpisodeSwitch(
			2,
			async (sw) => {
				sw.hold(() => false);
				sw.unreplaced();
			},
			p
		);
		expect(did).not.toContain('putBack');
	});

	it('answers whether the player opened as it notes it', async () => {
		const { p } = page();
		const answers: boolean[] = [];
		await runEpisodeSwitch(
			2,
			async (sw) => {
				answers.push(sw.landed(true), sw.landed(false));
			},
			p
		);
		expect(answers).toEqual([true, false]);
	});
});

describe('runEpisodeSwitch — a throw nobody holds', () => {
	it('shows the worded failure for a throw before the lock, logged once', async () => {
		const logged = quiet();
		const { p, did, shown } = page();
		const thrown = new Error('the request cannot be built');
		await expect(
			runEpisodeSwitch(
				5,
				() => {
					throw thrown;
				},
				p
			)
		).resolves.toBeUndefined();
		// Nothing was held or taken, so nothing is let go or put back.
		expect(did).toEqual(['showFailure']);
		expect(shown).toEqual([{ episode: 5, message: 'worded: the request cannot be built' }]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('lets the lock go, shows the failure and puts the error back for a throw while it holds', async () => {
		const logged = quiet();
		const { p, shown, state } = page();
		const thrown = new Error('the episode cannot be followed');
		await runEpisodeSwitch(
			5,
			async (sw) => {
				sw.hold(() => true);
				await Promise.resolve();
				throw thrown;
			},
			p
		);
		expect(state).toEqual({ error: 'the stream broke', busy: false });
		expect(shown).toEqual([{ episode: 5, message: 'worded: the episode cannot be followed' }]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing more for a throw once the player opened on the switch', async () => {
		const logged = quiet();
		const { p, did, state } = page();
		await runEpisodeSwitch(
			5,
			async (sw) => {
				sw.hold(() => true);
				sw.landed(true);
				throw new Error('the watch cannot be recorded');
			},
			p
		);
		expect(did).toEqual(['hold 5', 'takeError', 'letGo']);
		expect(state).toEqual({ error: null, busy: false });
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing for a throw once the viewer left', async () => {
		quiet();
		const { p, did } = page();
		await runEpisodeSwitch(
			5,
			async (sw) => {
				sw.hold(() => false);
				throw new Error('late');
			},
			p
		);
		expect(did).toEqual(['hold 5', 'takeError', 'letGo']);
	});

	it('does not say a failure twice, nor put the error back twice', async () => {
		quiet();
		const { p, did } = page();
		await runEpisodeSwitch(
			5,
			async (sw) => {
				sw.hold(() => true);
				sw.failed('the source is down');
				throw new Error('after the failure');
			},
			p
		);
		expect(did.filter((d) => d === 'showFailure')).toHaveLength(1);
		expect(did.filter((d) => d === 'putBack')).toHaveLength(1);
	});

	it('still puts the error back when wording the failure throws, both logged on one line', async () => {
		const logged = quiet();
		const { p, did, state } = page();
		const thrown = new Error('first');
		const again = new Error('the copy cannot be worded');
		p.word = () => {
			throw again;
		};
		await runEpisodeSwitch(
			5,
			async (sw) => {
				sw.hold(() => true);
				throw thrown;
			},
			p
		);
		expect(did).not.toContain('showFailure');
		expect(state).toEqual({ error: 'the stream broke', busy: false });
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toEqual(expect.arrayContaining([thrown, again]));
	});

	it('never rejects; lets go exactly what it held, and says a throw only while it is the viewer’s', async () => {
		type Stage = 'before' | 'held' | 'failed' | 'landed' | 'none';
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<Stage>('before', 'held', 'failed', 'landed', 'none'),
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.string(), { nil: null }),
				async (stage, here, sync, error) => {
					const logged = quiet();
					const { p, did, state } = page(error);
					const body = (sw: EpisodeSwitch) => {
						if (stage !== 'before') sw.hold(() => here);
						if (stage === 'failed') sw.failed('failed');
						if (stage === 'landed') sw.landed(true);
						if (stage === 'none') return Promise.resolve();
						if (sync) throw new Error('thrown');
						return Promise.reject(new Error('thrown'));
					};
					await runEpisodeSwitch(1, body, p);
					const held = stage !== 'before';
					expect(state.busy).toBe(false);
					expect(did.filter((d) => d === 'letGo')).toHaveLength(held ? 1 : 0);
					const told = did.filter((d) => d === 'showFailure').length;
					const saysThrow = stage === 'before' || (stage === 'held' && here);
					expect(told).toBe(stage === 'failed' || saysThrow ? 1 : 0);
					// The stream keeps its error unless the switch replaced it or
					// the viewer left.
					const kept = stage === 'failed' || (stage === 'held' && here) || stage === 'before';
					expect(state.error).toBe(kept ? error : null);
					expect(logged).toHaveBeenCalledTimes(stage === 'none' ? 0 : 1);
					logged.mockRestore();
				}
			)
		);
	});
});
