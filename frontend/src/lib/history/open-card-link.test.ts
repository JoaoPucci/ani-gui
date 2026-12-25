// Opening Home's picker for a guessed Continue card.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	failedResumeGuess,
	openCardLink,
	type CardCheck,
	type OpenCardLinkDeps
} from './open-card-link';

function world(
	check: CardCheck | (() => Promise<CardCheck>),
	busy = () => false,
	present = () => true
) {
	const log: string[] = [];
	const deps: OpenCardLinkDeps = {
		busy,
		present,
		dismissFailure: () => log.push('dismiss'),
		stillGuessed: async (row, matchId) => {
			log.push(`check:${row}:${matchId}`);
			return typeof check === 'function' ? check() : check;
		},
		checkFailed: () => log.push('check-failed'),
		start: (episode) => log.push(`start:${episode}`)
	};
	return { deps, log };
}

describe('openCardLink', () => {
	it('opens the picker on a card still guessed, naming the episode, the overlay gone first', async () => {
		const { deps, log } = world(true);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('opened');
		expect(log).toEqual(['dismiss', 'check:row-1:42', 'start:3']);
	});

	it('names the episode the card offers once its check is in', async () => {
		// A page that lands during the check moves the card on: the
		// picker names where it stands then.
		let episode = 20;
		const { deps, log } = world(async () => {
			episode = 21;
			return true;
		});
		expect(await openCardLink('row-1', '42', () => episode, deps)).toBe('opened');
		expect(log).toContain('start:21');
	});

	it('names the episode a question still out about the card answers, once it does', async () => {
		// The card is asked about again while its check is out (its show's
		// airing landed): the picker names that answer, not the one before.
		let answer!: (episode: number) => void;
		const asked = new Promise<number>((r) => (answer = r));
		const { deps, log } = world(true);
		// The reader as Home's pill hands it: one that waits for the answer.
		const opening = openCardLink('row-1', '42', () => asked, deps);
		await Promise.resolve();
		await Promise.resolve();
		expect(log.some((l) => l.startsWith('start:'))).toBe(false);
		answer(5);
		expect(await opening).toBe('opened');
		expect(log).toEqual(['dismiss', 'check:row-1:42', 'start:5']);
	});

	it('opens nothing for a viewer who left while the answer was out', async () => {
		// Home's pill waits for the card's check, up to its bound: a viewer
		// who left Home, or followed a link, meanwhile is shown no picker.
		let answer!: (episode: number) => void;
		const asked = new Promise<number>((r) => (answer = r));
		let here = true;
		const { deps, log } = world(true);
		const opening = openCardLink('row-1', '42', () => asked, { ...deps, stillHere: () => here });
		await Promise.resolve();
		await Promise.resolve();
		here = false;
		answer(5);
		expect(await opening).toBe('overtaken');
		expect(log).toEqual(['dismiss', 'check:row-1:42']);
	});

	it('opens nothing when a remove or clear began while the answer was out', async () => {
		let answer!: (episode: number) => void;
		const asked = new Promise<number>((r) => (answer = r));
		let busy = false;
		const { deps, log } = world(true, () => busy);
		const opening = openCardLink('row-1', '42', () => asked, deps);
		await Promise.resolve();
		await Promise.resolve();
		busy = true;
		answer(5);
		expect(await opening).toBe('overtaken');
		expect(log.some((l) => l.startsWith('start:'))).toBe(false);
	});

	it('opens the picker naming none when where the card goes could not be asked', async () => {
		const { deps, log } = world(true);
		expect(await openCardLink('row-1', '42', () => null, deps)).toBe('opened');
		expect(log).toEqual(['dismiss', 'check:row-1:42', 'start:null']);
	});

	it('does nothing while a remove or Clear history is out', async () => {
		const { deps, log } = world(true, () => true);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('held');
		expect(log).toEqual([]);
	});

	it('says a check that could not be read, and opens nothing', async () => {
		const { deps, log } = world('unread');
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('unread');
		expect(log).toEqual(['dismiss', 'check:row-1:42', 'check-failed']);
	});

	it('says a card whose line could not be read could not be checked, and opens nothing', async () => {
		// Codex review: the card's own row is not the line its pill stands for.
		const { deps, log } = world(true);
		expect(await openCardLink(null, '42', () => 3, deps)).toBe('unread');
		expect(log).toEqual(['dismiss', 'check-failed']);
	});

	it('holds a card whose line could not be read while a remove or Clear history is out', async () => {
		const { deps, log } = world(true, () => true);
		expect(await openCardLink(null, '42', () => 3, deps)).toBe('held');
		expect(log).toEqual([]);
	});

	it('opens nothing, and says nothing, for a card settled since the cards were read', async () => {
		const { deps, log } = world(false);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('settled');
		expect(log).toEqual(['dismiss', 'check:row-1:42']);
	});

	it('opens nothing when a remove or clear began while the check was out', async () => {
		let busy = false;
		const { deps, log } = world(
			async () => {
				busy = true;
				return true;
			},
			() => busy
		);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('overtaken');
		expect(log).not.toContain('start:3');
	});

	it('says nothing of a check that could not be read when a remove or clear began meanwhile', async () => {
		let busy = false;
		const { deps, log } = world(
			async () => {
				busy = true;
				return 'unread';
			},
			() => busy
		);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('overtaken');
		expect(log).toEqual(['dismiss', 'check:row-1:42']);
	});

	// A remove or Clear history that began and landed while the opening
	// waited leaves nothing busy: the card is gone, and nothing opens or
	// is said for it.
	it('opens nothing, and says nothing, for a card already gone', async () => {
		const { deps, log } = world(true, undefined, () => false);
		expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('gone');
		expect(log).toEqual([]);
	});

	for (const check of [true, 'unread'] as const) {
		it(`opens nothing, and says nothing, for a card removed while its check was out (${check})`, async () => {
			let present = true;
			const { deps, log } = world(
				async () => {
					present = false;
					return check;
				},
				undefined,
				() => present
			);
			expect(await openCardLink('row-1', '42', () => 3, deps)).toBe('gone');
			expect(log).toEqual(['dismiss', 'check:row-1:42']);
		});
	}

	it('opens nothing for a card removed while the episode it names was read', async () => {
		let present = true;
		const { deps, log } = world(true, undefined, () => present);
		const episode = async () => {
			present = false;
			return 3;
		};
		expect(await openCardLink('row-1', '42', episode, deps)).toBe('gone');
		expect(log).toEqual(['dismiss', 'check:row-1:42']);
	});
});

describe('openCardLink, nobody holding its promise', () => {
	afterEach(() => vi.restoreAllMocks());
	const boom = new Error('boom');
	const throws = () => {
		throw boom;
	};

	/** A world whose `name` dep throws. */
	function throwing(name: keyof OpenCardLinkDeps | 'episode') {
		const { deps, log } = world(true);
		const said = deps.checkFailed;
		const broken: OpenCardLinkDeps = {
			...deps,
			checkFailed: () => {
				said();
				if (name === 'checkFailed') throw boom;
			}
		};
		if (name === 'stillGuessed') broken.stillGuessed = async () => throws();
		else if (name !== 'checkFailed' && name !== 'episode') broken[name] = throws;
		const episode = name === 'episode' ? throws : () => 3;
		return { deps: broken, log, episode };
	}

	for (const name of ['busy', 'dismissFailure', 'stillGuessed', 'episode', 'start'] as const) {
		it(`says the card could not be checked when ${name} throws, logged once`, async () => {
			const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
			const { deps, log, episode } = throwing(name);
			expect(await openCardLink('row-1', '42', episode, deps)).toBe('unread');
			expect(log.filter((l) => l === 'check-failed')).toHaveLength(1);
			expect(logged).toHaveBeenCalledTimes(1);
			expect(logged.mock.calls[0]).toContain(boom);
		});
	}

	it('says it once when saying so throws, logged once', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { deps, log, episode } = throwing('checkFailed');
		expect(await openCardLink(null, '42', episode, deps)).toBe('unread');
		expect(log.filter((l) => l === 'check-failed')).toHaveLength(1);
		expect(logged).toHaveBeenCalledTimes(1);
	});
});

describe('openCardLink — a check that does not answer', () => {
	const WAIT_MS = 5000;
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => void vi.useRealTimers());

	it('says after five seconds that the card could not be checked, and a late answer opens nothing', async () => {
		const { deps, log } = world(
			() => new Promise((resolve) => setTimeout(() => resolve(true), WAIT_MS * 2))
		);
		let opening: string | null = null;
		void openCardLink('r1', 'm1', () => 3, deps).then((o) => (opening = o));
		await vi.advanceTimersByTimeAsync(WAIT_MS - 1);
		expect(opening).toBeNull();
		await vi.advanceTimersByTimeAsync(1);
		expect(opening).toBe('unread');
		await vi.advanceTimersByTimeAsync(WAIT_MS * 2);
		expect(log).toEqual(['dismiss', 'check:r1:m1', 'check-failed']);
	});

	it('opens for a card found guessed in time, else says so once, whenever it answers (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc
					.option(fc.integer({ min: 0, max: WAIT_MS * 3 }), { nil: null })
					.filter((ms) => ms !== WAIT_MS),
				async (ms) => {
					const { deps, log } = world(
						() =>
							new Promise((resolve) => {
								if (ms !== null) setTimeout(() => resolve(true), ms);
							})
					);
					void openCardLink('r1', 'm1', () => 3, deps);
					await vi.advanceTimersByTimeAsync(WAIT_MS * 4);
					const last = ms !== null && ms < WAIT_MS ? 'start:3' : 'check-failed';
					expect(log).toEqual(['dismiss', 'check:r1:m1', last]);
				}
			),
			{ numRuns: 60 }
		);
	});
});

describe('openCardLink — a viewer who left Home while the card was checked', () => {
	const WAIT_MS = 5000;
	beforeEach(() => void vi.useFakeTimers());
	afterEach(() => {
		vi.useRealTimers();
		vi.restoreAllMocks();
	});

	it('is told nothing, whatever the check answers and whenever it does, and no picker opens (property)', async () => {
		vi.spyOn(console, 'error').mockImplementation(() => {});
		await fc.assert(
			fc.asyncProperty(
				fc.constantFrom<CardCheck | 'throws' | 'never'>(true, false, 'unread', 'throws', 'never'),
				fc.integer({ min: 0, max: WAIT_MS * 2 }),
				fc.integer({ min: 0, max: WAIT_MS * 2 }),
				async (check, answersAt, leavesAt) => {
					const settlesAt = check === 'never' ? WAIT_MS : Math.min(answersAt, WAIT_MS);
					fc.pre(leavesAt !== settlesAt && answersAt !== WAIT_MS);
					const { deps, log } = world(
						() =>
							new Promise((resolve, reject) => {
								if (check === 'never') return;
								setTimeout(
									() => (check === 'throws' ? reject(new Error('down')) : resolve(check)),
									answersAt
								);
							})
					);
					let here = true;
					setTimeout(() => (here = false), leavesAt);
					void openCardLink('r1', 'm1', () => 3, { ...deps, stillHere: () => here });
					await vi.advanceTimersByTimeAsync(WAIT_MS * 3);
					const said = log.filter((l) => l === 'check-failed' || l.startsWith('start:'));
					if (leavesAt < settlesAt) expect(said).toEqual([]);
					else expect(said).toHaveLength(check === false && answersAt < WAIT_MS ? 0 : 1);
				}
			),
			{ numRuns: 100 }
		);
	});

	it('is told nothing of a card whose line could not be read', async () => {
		const { deps, log } = world(true);
		expect(await openCardLink(null, '42', () => 3, { ...deps, stillHere: () => false })).toBe(
			'overtaken'
		);
		expect(log).toEqual([]);
	});
});

describe('failedResumeGuess', () => {
	const LINE = { id: 'listing:black-clover-949', title: 'Black Clover' };
	const args = { guess: true, row: LINE.id, matchId: '12625', episode: 1 };
	const deps = (check: CardCheck, current = () => true) => ({
		line: (row: string) => (row === LINE.id ? LINE : undefined),
		stillGuessed: async () => check,
		isCurrent: current
	});

	it("offers the pick for a guess still standing, naming the line's title and the episode", async () => {
		expect(await failedResumeGuess(args, deps(true))).toEqual({
			row: LINE.id,
			matchId: '12625',
			title: 'Black Clover',
			episode: 1
		});
	});

	it('offers it for a check that could not be read, since the pick checks again', async () => {
		expect(await failedResumeGuess(args, deps('unread'))).toMatchObject({ row: LINE.id });
	});

	it('offers none for a card settled since, a play no guess opened, or a line gone', async () => {
		expect(await failedResumeGuess(args, deps(false))).toBeUndefined();
		expect(await failedResumeGuess({ ...args, guess: false }, deps(true))).toBeUndefined();
		expect(await failedResumeGuess({ ...args, row: 'gone' }, deps(true))).toBeUndefined();
	});

	it('offers none for a play whose line could not be read: the row it played may not be the line', async () => {
		expect(await failedResumeGuess({ ...args, unread: true }, deps(true))).toBeUndefined();
	});

	it('shows nothing once the viewer moved on while the check was out', async () => {
		expect(
			await failedResumeGuess(
				args,
				deps(true, () => false)
			)
		).toBeNull();
	});
});

describe('failedResumeGuess — a check that does not answer', () => {
	afterEach(() => void vi.useRealTimers());
	// The resume's loading overlay is up, over its play's own failure,
	// until the check is in.
	const WAIT_MS = 5000;
	const LINE = { id: 'listing:black-clover-949', title: 'Black Clover' };
	const ARGS = { guess: true, row: LINE.id, matchId: '12625', episode: 1 };
	const OFFER = { row: LINE.id, matchId: '12625', title: LINE.title, episode: 1 };

	it('offers the pick after five seconds, as for one that could not be read, and else as it answers (property)', async () => {
		vi.useFakeTimers();
		await fc.assert(
			fc.asyncProperty(
				fc
					.option(fc.integer({ min: 0, max: WAIT_MS * 3 }), { nil: null })
					.filter((ms) => ms !== WAIT_MS),
				fc.constantFrom<CardCheck>(true, false, 'unread'),
				async (ms, check) => {
					let answer: unknown = 'none yet';
					void failedResumeGuess(ARGS, {
						line: () => LINE,
						stillGuessed: () =>
							new Promise((resolve) => {
								if (ms !== null) setTimeout(() => resolve(check), ms);
							}),
						isCurrent: () => true
					}).then((offer) => (answer = offer));
					await vi.advanceTimersByTimeAsync(WAIT_MS);
					const inTime = ms !== null && ms < WAIT_MS;
					expect(answer).toEqual(inTime && check === false ? undefined : OFFER);
				}
			),
			{ numRuns: 60 }
		);
	});
});
