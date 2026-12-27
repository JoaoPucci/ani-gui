import { describe, expect, it } from 'vitest';
import * as fc from 'fast-check';
import type { OfferedEpisodes } from '$lib/availability/episode-offer';
import type { Steps } from '$lib/availability/steps';
import { heldStep, type HeldStepFacts } from './held-step';
import { stepsEnabled, type StepFacts } from './step-enabled';

/** The steps from episode 6, whose step on goes to `episode`. */
function steps(episode: number, open: boolean, held = false): Steps {
	return {
		resume: { episode: 6 },
		around: { previous: { episode: 5, open: true }, next: { episode, open } },
		download: { from: 1, to: 12 },
		...(held ? { recheck_in: 60, next_held: true } : {})
	};
}

/** Next judged with its step closed and nothing else holding it. */
const shutByStep: StepFacts = {
	episodic: true,
	previousOpen: true,
	nextOpen: false,
	unanswered: false,
	switching: false,
	previousRefused: false,
	nextRefused: false
};

const offer = (withheld: OfferedEpisodes['withheld'] = []): OfferedEpisodes => ({
	alsoPlayable: [],
	withheld,
	joined: []
});

function facts(over: Partial<HeldStepFacts> = {}): HeldStepFacts {
	return { sourcesOn: true, steps: steps(7, false), offered: offer(), step: shutByStep, ...over };
}

describe('heldStep', () => {
	it('names the episode a plain hole shut the step on at', () => {
		expect(heldStep(facts({ steps: steps(7, false, true) }))).toBe(7);
	});

	it('names an episode the check withholds, the step on shut past the count', () => {
		const offered = offer([{ from: 7, to: 12 }]);
		expect(heldStep(facts({ offered }))).toBe(7);
	});

	it('names none with the video sources off, whatever the answer or the check says', () => {
		const offered = offer([{ from: 7, to: 12 }]);
		expect(heldStep(facts({ sourcesOn: false, steps: steps(7, false, true), offered }))).toBeNull();
	});

	it('names none at a step shut by the show’s end, nothing withheld there', () => {
		expect(
			heldStep(facts({ steps: steps(13, false), offered: offer([{ from: 3, to: 4 }]) }))
		).toBeNull();
		expect(heldStep(facts({ offered: null }))).toBeNull();
	});

	it('names none at an open step, or with no steps in', () => {
		const open: StepFacts = { ...shutByStep, nextOpen: true };
		expect(heldStep(facts({ steps: steps(7, true), step: open }))).toBeNull();
		expect(heldStep(facts({ steps: undefined }))).toBeNull();
		expect(heldStep(facts({ steps: { ...steps(7, false, true), around: undefined } }))).toBeNull();
	});

	it('names none at an extra, which no withheld run holds', () => {
		expect(
			heldStep(facts({ steps: steps(6.5, false), offered: offer([{ from: 6, to: 7 }]) }))
		).toBeNull();
	});

	it('names none while Next is shut for anything besides its step', () => {
		for (const over of [
			{ episodic: false },
			{ switching: true },
			{ nextRefused: true }
		] satisfies Partial<StepFacts>[]) {
			expect(
				heldStep(facts({ steps: steps(7, false, true), step: { ...shutByStep, ...over } })),
				JSON.stringify(over)
			).toBeNull();
		}
		// Not in: Next takes a press, which waits for the answer.
		expect(
			heldStep(facts({ steps: steps(7, false, true), step: { ...shutByStep, unanswered: true } }))
		).toBeNull();
	});

	it('names the step on only while Next is shut by it, closed, held', () => {
		const span = fc.record({
			from: fc.integer({ min: 1, max: 20 }),
			to: fc.integer({ min: 1, max: 20 })
		});
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.oneof(fc.integer({ min: 1, max: 20 }), fc.double({ min: 1, max: 20, noNaN: true })),
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.array(span, { maxLength: 3 }), { nil: null }),
				fc.record({
					episodic: fc.boolean(),
					previousOpen: fc.boolean(),
					nextOpen: fc.boolean(),
					unanswered: fc.boolean(),
					switching: fc.boolean(),
					previousRefused: fc.boolean(),
					nextRefused: fc.boolean()
				}),
				(sourcesOn, episode, open, held, withheld, step) => {
					const offered = withheld === null ? null : offer(withheld);
					const named = heldStep({ sourcesOn, steps: steps(episode, open, held), offered, step });
					if (named === null) return;
					expect(named).toBe(episode);
					expect(sourcesOn).toBe(true);
					expect(open).toBe(false);
					expect(Number.isInteger(episode)).toBe(true);
					expect(stepsEnabled(step).next).toBe(false);
					expect(stepsEnabled({ ...step, nextOpen: true }).next).toBe(true);
					expect(held || withheld!.some((s) => s.from <= episode && episode <= s.to)).toBe(true);
				}
			)
		);
	});
});
