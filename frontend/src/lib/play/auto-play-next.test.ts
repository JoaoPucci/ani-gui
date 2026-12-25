// Whether the player goes on by itself when an episode ends. Where it
// goes on to, and whether that step is open, is the backend's answer
// (offer/steps.rs, held to the shared vectors with these cases); these
// tests take it from the fake of that route.
import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { decideAutoPlayNext } from './auto-play-next';
import { fakeStep } from '../../test/steps-fake';

/** The step on from `playing`, as the backend answers it. */
const next = (playing: number, cap: number | null, extras: string[] = []) =>
	fakeStep({ playing, cap, extras }).around!.next;

describe('decideAutoPlayNext', () => {
	it('does not advance when the toggle is disabled', () => {
		// Disabled is the default — explicitly verify it never advances,
		// even mid-series. Otherwise a config-load race could let the
		// `ended` handler fire before settings arrive and silently start
		// auto-advancing under the user.
		expect(decideAutoPlayNext({ enabled: false, next: next(1, 12) })).toEqual({
			advance: false
		});
	});

	it('advances to the step on when enabled and it is open', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(5, 12) })).toEqual({
			advance: true,
			target: 6
		});
	});

	it('does not advance past the last known episode', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(12, 12) })).toEqual({
			advance: false
		});
	});

	it('advances when the count is unknown — let upstream stop the chain', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(99, null) })).toEqual({
			advance: true,
			target: 100
		});
	});

	it('does not advance without an answer for the episode playing, and says so', () => {
		// The backend could not be asked: the player stays where it is
		// rather than guess at a step, and the viewer is told why.
		expect(decideAutoPlayNext({ enabled: true, next: null })).toEqual({
			advance: false,
			unanswered: true
		});
		expect(decideAutoPlayNext({ enabled: true, next: undefined })).toEqual({
			advance: false,
			unanswered: true
		});
	});

	it('says nothing of a missing answer when it would not have advanced anyway', () => {
		for (const input of [
			{ enabled: false, next: undefined },
			{ enabled: true, next: undefined, handedOff: true },
			{ enabled: true, next: undefined, atEnd: false }
		]) {
			expect(decideAutoPlayNext(input), JSON.stringify(input)).toEqual({ advance: false });
		}
	});

	it('says it could not ask only when there is no answer, for any input', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.record({ episode: fc.integer({ min: 1, max: 99 }), open: fc.boolean() }), {
					nil: undefined
				}),
				(enabled, handedOff, stepOpen, atEnd, step) => {
					const decision = decideAutoPlayNext({ enabled, handedOff, stepOpen, atEnd, next: step });
					const unanswered = 'unanswered' in decision && decision.unanswered === true;
					expect(unanswered).toBe(enabled && !handedOff && atEnd && step === undefined);
					if (unanswered) expect(decision.advance).toBe(false);
				}
			)
		);
	});

	it('goes where the step goes, an extra listed beside the one playing included', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(12.1, 12, ['12.1', '12.2']) })).toEqual({
			advance: true,
			target: 12.2
		});
		expect(decideAutoPlayNext({ enabled: true, next: next(7.5, 12) })).toEqual({
			advance: true,
			target: 8
		});
	});
});

describe('decideAutoPlayNext — where the player has no next step', () => {
	// The Up next card shows only where the player's own next step is
	// closed, and appears as the video ends: auto-play, which also acts
	// at the end, must have nothing to start there, or it would race it.
	it('never advances where the next-episode step is closed', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.integer({ min: 0, max: 30 }),
					fc.integer({ min: 2, max: 60 }).map((n) => n / 2)
				),
				fc.boolean(),
				fc.boolean(),
				(episode, enabled, stepOpen) => {
					expect(decideAutoPlayNext({ enabled, next: { episode, open: false }, stepOpen })).toEqual(
						{ advance: false }
					);
				}
			)
		);
	});
});

describe('decideAutoPlayNext — an episode handed to another player', () => {
	it('never advances the embedded player on its own', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(1, 12), handedOff: true })).toEqual({
			advance: false
		});
		expect(decideAutoPlayNext({ enabled: true, next: next(1, 12), handedOff: false })).toEqual({
			advance: true,
			target: 2
		});
	});
});

describe('decideAutoPlayNext — a step the player has closed', () => {
	it('does not advance where the next-episode step is closed, whatever the counts allow', () => {
		// A page whose id moved to a 12-episode show, still counting the
		// 24 of the show it opened on, at the finale this show's franchise found.
		expect(decideAutoPlayNext({ enabled: true, next: next(12, 24), stepOpen: false })).toEqual({
			advance: false
		});
		expect(decideAutoPlayNext({ enabled: true, next: next(12, 24), stepOpen: true })).toEqual({
			advance: true,
			target: 13
		});
	});
});

describe('decideAutoPlayNext — an episode no longer at its end', () => {
	it('advances only while the episode is still at its end', () => {
		expect(decideAutoPlayNext({ enabled: true, next: next(5, 12), atEnd: false })).toEqual({
			advance: false
		});
		expect(decideAutoPlayNext({ enabled: true, next: next(5, 12), atEnd: true })).toEqual({
			advance: true,
			target: 6
		});
	});

	it('never advances an episode the viewer went back into, whatever else holds', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 30 }),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				fc.boolean(),
				(episode, enabled, open, handedOff, stepOpen) => {
					expect(
						decideAutoPlayNext({
							enabled,
							next: { episode, open },
							handedOff,
							stepOpen,
							atEnd: false
						})
					).toEqual({ advance: false });
				}
			)
		);
	});
});
