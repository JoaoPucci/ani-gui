import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { launchHandoff, type HandoffLaunch } from './handoff-launch';

afterEach(() => vi.restoreAllMocks());

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

/** A launch that records what it did to the page, in order. */
function launch(overrides: Partial<HandoffLaunch> = {}, current = true) {
	const did: string[] = [];
	const failures: [string, unknown][] = [];
	const l: HandoffLaunch = {
		owner: { showId: 'k1', visit: 1, isCurrent: () => current },
		stop: () => did.push('stop'),
		setBusy: (busy) => did.push(busy ? 'busy' : 'idle'),
		launch: async () => {
			did.push('launch');
		},
		word: async (e) => `worded: ${(e as Error).message}`,
		plain: (e) => `plain: ${(e as Error).message}`,
		played: () => did.push('played'),
		failed: (message, error) => {
			did.push('failed');
			failures.push([message, error]);
		},
		...overrides
	};
	return { l, did, failures };
}

describe('launchHandoff — a launch that settles itself', () => {
	it('stops the video, holds busy for the launch, and says it started', async () => {
		const logged = quiet();
		const { l, did } = launch();
		await launchHandoff('launch', l);
		expect(did).toEqual(['stop', 'busy', 'launch', 'played', 'idle']);
		expect(logged).not.toHaveBeenCalled();
	});

	it('shows a failed launch worded with the other audio', async () => {
		const down = new Error('down');
		const { l, failures } = launch({ launch: () => Promise.reject(down) });
		await launchHandoff('launch', l);
		expect(failures).toEqual([['worded: down', down]]);
	});

	it('says nothing of a failure once the viewer left', async () => {
		const { l, did } = launch({ launch: () => Promise.reject(new Error('down')) }, false);
		await launchHandoff('launch', l);
		expect(did).not.toContain('failed');
	});
});

describe('launchHandoff — a throw nobody holds', () => {
	it("shows the launch's own failure, plainly, when wording it throws", async () => {
		const logged = quiet();
		const down = new Error('down');
		const thrown = new Error('the lookup broke');
		const { l, did, failures } = launch({
			launch: () => Promise.reject(down),
			word: () => Promise.reject(thrown)
		});
		await expect(launchHandoff('launch', l)).resolves.toBeUndefined();
		expect(failures).toEqual([['plain: down', down]]);
		expect(did.at(-1)).toBe('idle');
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('shows a failure for a throw before the launch, with busy never left up', async () => {
		const logged = quiet();
		const thrown = new Error('the video cannot be stopped');
		const { l, did, failures } = launch({
			stop: () => {
				throw thrown;
			}
		});
		await launchHandoff('launch', l);
		expect(did).not.toContain('busy');
		expect(failures).toEqual([['plain: the video cannot be stopped', thrown]]);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('says nothing more when saying a started launch throws', async () => {
		const logged = quiet();
		const { l, did } = launch({
			played: () => {
				throw new Error('the toast broke');
			}
		});
		await launchHandoff('launch', l);
		expect(did).not.toContain('failed');
		expect(did.at(-1)).toBe('idle');
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('does not show a failure twice when showing it throws', async () => {
		quiet();
		let shown = 0;
		const { l } = launch({
			launch: () => Promise.reject(new Error('down')),
			failed: () => {
				shown += 1;
				throw new Error('the overlay broke');
			}
		});
		await launchHandoff('launch', l);
		expect(shown).toBe(1);
	});

	it('says nothing for a throw once the viewer left', async () => {
		quiet();
		const { l, did } = launch(
			{
				stop: () => {
					throw new Error('late');
				}
			},
			false
		);
		await launchHandoff('launch', l);
		expect(did).not.toContain('failed');
	});

	it('never rejects; busy never stays up; a throw is said at most once, only to the viewer', async () => {
		const steps = ['stop', 'launch', 'word', 'played', 'failed'] as const;
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom(...steps),
				fc.boolean(),
				fc.boolean(),
				async (step, current, launchFails) => {
					const logged = quiet();
					const thrown = new Error(step);
					let shown = 0;
					let busy = false;
					const { l } = launch(
						{
							setBusy: (b) => (busy = b),
							launch: () =>
								step === 'launch' || launchFails ? Promise.reject(thrown) : Promise.resolve(),
							failed: () => {
								shown += 1;
								if (step === 'failed') throw thrown;
							},
							...(step === 'stop' || step === 'played'
								? {
										[step]: () => {
											throw thrown;
										}
									}
								: {}),
							...(step === 'word' ? { word: () => Promise.reject(thrown) } : {})
						},
						current
					);
					await launchHandoff('launch', l);
					expect(busy).toBe(false);
					expect(shown).toBeLessThanOrEqual(1);
					if (!current) expect(shown).toBe(0);
					logged.mockRestore();
				}
			)
		);
	});
});
