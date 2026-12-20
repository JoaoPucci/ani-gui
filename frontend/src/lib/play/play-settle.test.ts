import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { settlePlay, wordedOrPlain, type PlaySettlePage } from './play-settle';

afterEach(() => vi.restoreAllMocks());

/** A page that records what the settle did to it, in order. */
function page(current = true) {
	const did: string[] = [];
	const shown: { episode: number; message: string }[] = [];
	const p: PlaySettlePage = {
		letGo: () => did.push('letGo'),
		isCurrent: () => current,
		showFailure: (episode, message) => {
			did.push('showFailure');
			shown.push({ episode, message });
		},
		word: (thrown) => `worded: ${(thrown as Error).message}`
	};
	return { p, did, shown };
}

describe('settlePlay', () => {
	it('leaves the page alone when the play settles itself', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { p, did } = page();
		await settlePlay(3, async () => {}, p);
		expect(did).toEqual([]);
		expect(logged).not.toHaveBeenCalled();
	});

	it('takes the overlay down and shows the worded failure when the play throws', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { p, did, shown } = page();
		const thrown = new Error('the play broke');
		await expect(
			settlePlay(
				3,
				async () => {
					throw thrown;
				},
				p
			)
		).resolves.toBeUndefined();
		expect(did).toEqual(['letGo', 'showFailure']);
		expect(shown).toEqual([{ episode: 3, message: 'worded: the play broke' }]);
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it('settles a throw before the first await the same way', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { p, did } = page();
		await settlePlay(
			1,
			() => {
				throw new Error('at once');
			},
			p
		);
		expect(did).toEqual(['letGo', 'showFailure']);
	});

	it('takes the overlay down and says nothing once the viewer left the visit', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { p, did } = page(false);
		await settlePlay(
			2,
			async () => {
				throw new Error('late');
			},
			p
		);
		expect(did).toEqual(['letGo']);
	});

	it('never rejects; lets go exactly when the play threw, and shows a failure only for the current visit', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.boolean(),
				fc.boolean(),
				fc.integer({ min: 1, max: 2000 }),
				async (throws, current, ep) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const { p, did, shown } = page(current);
						await settlePlay(
							ep,
							async () => {
								if (throws) throw new Error('broke');
							},
							p
						);
						expect(did.includes('letGo')).toBe(throws);
						expect(shown).toEqual(
							throws && current ? [{ episode: ep, message: 'worded: broke' }] : []
						);
						expect(logged).toHaveBeenCalledTimes(throws ? 1 : 0);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});

describe('wordedOrPlain', () => {
	it("answers with the lookup's wording when it has one", async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const plain = vi.fn(() => 'plain');
		await expect(wordedOrPlain(async () => 'with the other audio', plain)).resolves.toBe(
			'with the other audio'
		);
		expect(plain).not.toHaveBeenCalled();
		expect(logged).not.toHaveBeenCalled();
	});

	it('answers with the plain copy when the lookup throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const thrown = new Error('the lookup broke');
		await expect(
			wordedOrPlain(
				async () => {
					throw thrown;
				},
				() => 'plain'
			)
		).resolves.toBe('plain');
		expect(logged).toHaveBeenCalledTimes(1);
		expect(logged.mock.calls[0]).toContain(thrown);
	});

	it("never rejects while the plain copy can be worded, and logs only the lookup's throw", async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.option(fc.string(), { nil: null }),
				fc.string(),
				async (worded, plain) => {
					const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
					try {
						const got = await wordedOrPlain(
							async () => {
								if (worded === null) throw new Error('broke');
								return worded;
							},
							() => plain
						);
						expect(got).toBe(worded ?? plain);
						expect(logged).toHaveBeenCalledTimes(worded === null ? 1 : 0);
					} finally {
						logged.mockRestore();
					}
				}
			)
		);
	});
});
