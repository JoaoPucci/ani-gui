// The shared vectors (tests/fixtures/steps/vectors.json) are the
// renderer's own cases from when it worked out where a viewer goes,
// with the answers its rules gave. The backend's rules are held to
// them (offer/steps.rs), and so is the renderer's fake of its route,
// which the renderer's tests answer through.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import type { Steps, StepsAsk } from './steps';
import { fakeStep } from '../../test/steps-fake';

interface Vector {
	case: string;
	ask: Required<StepsAsk>;
	steps: Steps;
}

const all: Vector[] = JSON.parse(
	readFileSync(
		path.resolve(
			path.dirname(fileURLToPath(import.meta.url)),
			'../../../../tests/fixtures/steps/vectors.json'
		),
		'utf8'
	)
);

describe('the steps vectors', () => {
	it('are all there', () => {
		expect(all.length).toBeGreaterThanOrEqual(40);
	});

	it.each(all.map((v) => [v.case, v] as const))('%s: the fake answers so', (_, v) => {
		expect(fakeStep(v.ask)).toEqual(v.steps);
	});
});
