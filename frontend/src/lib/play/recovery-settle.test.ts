import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { runRecovery, type Recovery } from './recovery-settle';

afterEach(() => vi.restoreAllMocks());

const quiet = () => vi.spyOn(console, 'error').mockImplementation(() => {});

describe('runRecovery', () => {
	it('puts nothing back for a recovery that settles itself', async () => {
		const logged = quiet();
		const putBack = vi.fn();
		await runRecovery(async (r) => {
			r.cleared('the stream broke', () => true);
		}, putBack);
		expect(putBack).not.toHaveBeenCalled();
		expect(logged).not.toHaveBeenCalled();
	});

	it('puts the error back for a throw once it went off screen, logged once', async () => {
		const logged = quiet();
		const putBack = vi.fn();
		const thrown = new Error('the toast cannot be worded');
		await expect(
			runRecovery(async (r) => {
				r.cleared('the stream broke', () => true);
				await Promise.resolve();
				throw thrown;
			}, putBack)
		).resolves.toBeUndefined();
		expect(putBack).toHaveBeenCalledExactlyOnceWith('the stream broke');
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('puts nothing back for a throw before the error went off screen', async () => {
		const logged = quiet();
		const putBack = vi.fn();
		await runRecovery(() => {
			throw new Error('the claim cannot be taken');
		}, putBack);
		expect(putBack).not.toHaveBeenCalled();
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('puts nothing back once the viewer left', async () => {
		quiet();
		const putBack = vi.fn();
		await runRecovery(async (r) => {
			r.cleared('the stream broke', () => false);
			throw new Error('late');
		}, putBack);
		expect(putBack).not.toHaveBeenCalled();
	});

	it('puts nothing back once a fresh switch took the stream over', async () => {
		quiet();
		const putBack = vi.fn();
		await runRecovery(async (r) => {
			r.cleared('the stream broke', () => true);
			r.handedOver();
			throw new Error('after the switch');
		}, putBack);
		expect(putBack).not.toHaveBeenCalled();
	});

	it('never rejects, and puts the error back exactly when a throw left it off screen for the viewer', async () => {
		type Stage = 'before' | 'cleared' | 'handed' | 'none';
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<Stage>('before', 'cleared', 'handed', 'none'),
				fc.boolean(),
				fc.boolean(),
				fc.string(),
				async (stage, here, sync, error) => {
					const logged = quiet();
					const putBack = vi.fn();
					const body = (r: Recovery) => {
						if (stage !== 'before') r.cleared(error, () => here);
						if (stage === 'handed') r.handedOver();
						if (stage === 'none') return Promise.resolve();
						if (sync) throw new Error('thrown');
						return Promise.reject(new Error('thrown'));
					};
					await runRecovery(body, putBack);
					const back = stage === 'cleared' && here;
					expect(putBack.mock.calls).toEqual(back ? [[error]] : []);
					expect(logged).toHaveBeenCalledTimes(stage === 'none' ? 0 : 1);
					logged.mockRestore();
				}
			)
		);
	});
});
