// The shared vectors (tests/fixtures/steps/vectors.json) are the
// renderer's own cases from when it worked out where a viewer goes,
// with the answers its rules gave. The backend's rules are held to
// them (offer/steps.rs), and so is the renderer's fake of its route,
// which the renderer's tests answer through.

import { describe, expect, it } from 'vitest';
import vectors from '../../../../tests/fixtures/steps/vectors.json';
import type { Steps, StepsAsk } from './steps';
import { fakeStep } from '../../test/steps-fake';
import { pickResumeEpisode } from '$lib/play/next-episode';
import { extraNumbers, nextEpisode, previousEpisode, stepAllowed } from '$lib/play/episode-number';
import { defaultRangeOnEnter } from '$lib/download/default-range';

interface Vector {
	case: string;
	ask: Required<StepsAsk>;
	steps: Steps;
}

const all = vectors as Vector[];

/** What the renderer's own rules answer for `ask`, as it answered
 *  before the backend did. */
function renderer(ask: Required<StepsAsk>): Steps {
	const extras = extraNumbers(ask.extras);
	const range = defaultRangeOnEnter(ask.download_max, 10);
	const out: Steps = {
		resume: { episode: pickResumeEpisode(ask.last_watched, ask.cap, ask.left_part_way) },
		download: { from: range.start, to: range.end }
	};
	if (ask.playing !== null) {
		const previous = previousEpisode(ask.playing, extras);
		const next = nextEpisode(ask.playing, extras);
		out.around = {
			previous: { episode: previous, open: previous >= 1 },
			next: { episode: next, open: stepAllowed(next, ask.cap, extras) }
		};
	}
	return out;
}

describe('the steps vectors', () => {
	it('are all there', () => {
		expect(all.length).toBeGreaterThanOrEqual(40);
	});

	it.each(all.map((v) => [v.case, v] as const))('%s: the renderer answered so', (_, v) => {
		expect(renderer(v.ask)).toEqual(v.steps);
	});

	it.each(all.map((v) => [v.case, v] as const))('%s: the fake answers so', (_, v) => {
		expect(fakeStep(v.ask)).toEqual(v.steps);
	});
});
