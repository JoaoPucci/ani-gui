import { describe, expect, it } from 'vitest';
import { FailedWarms } from './failed-warms';

describe('FailedWarms', () => {
	it('holds a warm back only where it failed', () => {
		const failed = new FailedWarms<string>();
		expect(failed.held('s|1|sub|', 'a')).toBe(false);
		failed.failed('s|1|sub|', 'a');
		expect(failed.held('s|1|sub|', 'a')).toBe(true);
		expect(failed.held('s|1|sub|', 'b')).toBe(false);
		expect(failed.held('s|2|sub|', 'a')).toBe(false);
	});

	it('keeps the place of the latest failure', () => {
		const failed = new FailedWarms<string>();
		failed.failed('s|1|sub|', 'a');
		failed.failed('s|1|sub|', 'b');
		expect(failed.held('s|1|sub|', 'a')).toBe(false);
		expect(failed.held('s|1|sub|', 'b')).toBe(true);
	});

	it('forgets a warm whose play succeeded', () => {
		const failed = new FailedWarms<string>();
		failed.failed('s|1|sub|', 'a');
		failed.forget('s|1|sub|');
		expect(failed.held('s|1|sub|', 'a')).toBe(false);
	});

	it("sweeps only the show's keys the sweep names", () => {
		const failed = new FailedWarms<string>();
		failed.failed('s|1|sub|', 'a');
		failed.failed('s|2|sub|uncensored', 'a');
		// A show whose id starts with another's is its own show.
		failed.failed('s2|1|sub|', 'a');
		failed.sweep('s', (key) => !key.endsWith('|uncensored'));
		expect(failed.held('s|1|sub|', 'a')).toBe(false);
		expect(failed.held('s|2|sub|uncensored', 'a')).toBe(true);
		expect(failed.held('s2|1|sub|', 'a')).toBe(true);
	});

	it('clears every failure', () => {
		const failed = new FailedWarms<string>();
		failed.failed('s|1|sub|', 'a');
		failed.failed('t|1|sub|', 'a');
		failed.clear();
		expect(failed.held('s|1|sub|', 'a')).toBe(false);
		expect(failed.held('t|1|sub|', 'a')).toBe(false);
	});
});
