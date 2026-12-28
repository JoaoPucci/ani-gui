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

// Where v0.19.0's `Number` and the backend read a tag differently, the
// backend's reading is the decided one (offer/resume_test.rs
// `tags_javascript_read_otherwise_are_read_as_decided`), and the fake
// reads as the backend does.
describe('the tag spellings read otherwise, by decision', () => {
	const next = (extras: string[], playing: number, cap: number | null) =>
		fakeStep({ cap, extras, playing }).around?.next;

	it.each(['0x10', '0X10'])('%s names no episode: Next from 15 stays shut past 12', (tag) => {
		expect(next([tag], 15, 12)).toEqual({ episode: 16, open: false });
	});

	it.each([
		['0b1', 0.5, 1],
		['0B1', 0.5, 1],
		['0o7', 6, 7],
		['0O7', 6, 7]
	] as const)('%s names no episode: Next past a cap of 0 stays shut', (tag, playing, onto) => {
		expect(next([tag], playing, 0)).toEqual({ episode: onto, open: false });
	});

	it.each(['\ufeff7.5', '7.5\ufeff'])('%j names no episode: Next from 7.2 goes to 8', (tag) => {
		expect(next([tag], 7.2, null)).toEqual({ episode: 8, open: true });
	});

	it.each(['\u00857.5', '7.5\u0085'])('%j names 7.5: Next from 7.2 goes to it', (tag) => {
		expect(next([tag], 7.2, null)).toEqual({ episode: 7.5, open: true });
	});
});
