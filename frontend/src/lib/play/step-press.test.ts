// Whether the answer to where the player's steps go is out. Whether a
// press is taken is the step rule's ($lib/play/step-enabled.test.ts).
// And what a press taken does (`pressStep`).
import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { pressStep, stepsWaiting, type StepPressDeps, type StepWay } from './step-press';

describe('stepsWaiting', () => {
	it('is while the question asked has no answer drawn and has not failed', () => {
		expect(stepsWaiting(true, false, false)).toBe(true);
	});

	it('is not before the question is asked, once it failed, or once it is answered', () => {
		expect(stepsWaiting(false, false, false)).toBe(false);
		expect(stepsWaiting(true, true, false)).toBe(false);
		expect(stepsWaiting(true, false, true)).toBe(false);
	});

	it('is exactly an asked question with neither an answer nor a failure', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (asked, unanswered, drawn) => {
				expect(stepsWaiting(asked, unanswered, drawn)).toBe(asked && !unanswered && !drawn);
			})
		);
	});
});

type Around = { around?: Record<StepWay, { episode: number; open: boolean }> };

/** A press's page: enabled, the audio known, the steps answered at once
 *  with both steps open (2 back, 4 on). */
function stepPage(over: Partial<StepPressDeps<Around>> = {}, steps?: Around) {
	const answer: Around | undefined = steps ?? {
		around: { previous: { episode: 2, open: true }, next: { episode: 4, open: true } }
	};
	const order: string[] = [];
	const deps: StepPressDeps<Around> = {
		enabled: () => true,
		audioKnown: () => true,
		inKnownAudio: vi.fn(),
		withSteps: vi.fn((act: (s: Around | undefined) => void) => act(answer)),
		waiting: vi.fn(() => () => {}),
		started: vi.fn(() => void order.push('started')),
		unchecked: vi.fn(() => void order.push('unchecked')),
		comeBack: vi.fn(() => void order.push('comeBack')),
		go: vi.fn((episode: number) => void order.push(`go ${episode}`)),
		...over
	};
	return { deps, order };
}

describe('pressStep', () => {
	it('goes where the step goes once it is answered, counted as started first', () => {
		for (const [way, episode] of [
			['previous', 2],
			['next', 4]
		] as const) {
			const { deps, order } = stepPage();
			pressStep(way, deps);
			expect(order).toEqual(['started', 'comeBack', `go ${episode}`]);
			expect(deps.withSteps).toHaveBeenCalledWith(expect.any(Function), deps.waiting);
		}
	});

	it('takes no press the button would turn away', () => {
		const { deps, order } = stepPage({ enabled: () => false });
		pressStep('next', deps);
		expect(deps.withSteps).not.toHaveBeenCalled();
		expect(deps.inKnownAudio).not.toHaveBeenCalled();
		expect(order).toEqual([]);
	});

	it('waits for the audio, then goes as a press made then', () => {
		let known = false;
		let again: () => void = () => {};
		const { deps, order } = stepPage({
			audioKnown: () => known,
			inKnownAudio: vi.fn((a: () => void) => void (again = a))
		});
		pressStep('next', deps);
		expect(deps.withSteps).not.toHaveBeenCalled();
		known = true;
		again();
		expect(order).toEqual(['started', 'comeBack', 'go 4']);
	});

	it('says so when where it goes could not be asked, and still counts as started', () => {
		const { deps, order } = stepPage({ withSteps: vi.fn((act) => act(undefined)) });
		pressStep('previous', deps);
		expect(order).toEqual(['started', 'unchecked']);
	});

	it('goes nowhere when the answer shuts the step, or the button turns it away by then', () => {
		const shut = stepPage(
			{},
			{
				around: { previous: { episode: 0, open: false }, next: { episode: 4, open: true } }
			}
		);
		pressStep('previous', shut.deps);
		expect(shut.order).toEqual(['started']);

		const none = stepPage({}, {});
		pressStep('next', none.deps);
		expect(none.order).toEqual(['started']);

		let enabled = true;
		const late = stepPage({
			enabled: () => enabled,
			withSteps: vi.fn((act) => {
				enabled = false;
				act({ around: { previous: { episode: 2, open: true }, next: { episode: 4, open: true } } });
			})
		});
		pressStep('next', late.deps);
		expect(late.order).toEqual(['started']);
	});

	it('switches at most once, only to an open step, while enabled (property)', () => {
		const step = fc.record({ episode: fc.integer({ min: 0, max: 30 }), open: fc.boolean() });
		fc.assert(
			fc.property(
				fc.constantFrom<StepWay>('previous', 'next'),
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.record({ previous: step, next: step }), { nil: undefined }),
				fc.boolean(),
				(way, enabled, answered, around, known) => {
					const { deps } = stepPage(
						{
							enabled: () => enabled,
							audioKnown: () => known,
							withSteps: vi.fn((act) => act(answered ? { around } : undefined))
						},
						undefined
					);
					pressStep(way, deps);
					const goes = enabled && known && answered && around?.[way].open === true;
					expect(deps.go).toHaveBeenCalledTimes(goes ? 1 : 0);
					if (goes) expect(deps.go).toHaveBeenCalledWith(around?.[way].episode);
					expect(deps.started).toHaveBeenCalledTimes(enabled && known ? 1 : 0);
					expect(deps.inKnownAudio).toHaveBeenCalledTimes(enabled && !known ? 1 : 0);
				}
			)
		);
	});
});
