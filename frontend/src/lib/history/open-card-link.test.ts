// Opening Home's picker for a guessed Continue card.

import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import {
	failedResumeGuess,
	openCardLink,
	type CardCheck,
	type OpenCardLinkDeps
} from './open-card-link';

function world(check: CardCheck | (() => Promise<CardCheck>), busy = () => false) {
	const log: string[] = [];
	const deps: OpenCardLinkDeps = {
		busy,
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

describe('failedResumeGuess', () => {
	const LINE = { id: 'hianime:black-clover-949', title: 'Black Clover' };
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
	const LINE = { id: 'hianime:black-clover-949', title: 'Black Clover' };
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
