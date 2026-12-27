import { afterEach, describe, expect, it, vi } from 'vitest';

import { onWatchesReplaced, watchesReplaced } from './watch-supersede';

afterEach(() => vi.restoreAllMocks());

describe('watchesReplaced', () => {
	it('tells every listener the show, or every show', () => {
		const heard: (string | null)[] = [];
		const stop = onWatchesReplaced((key) => heard.push(key));
		watchesReplaced('7');
		watchesReplaced(null);
		stop();
		watchesReplaced('8');
		expect(heard).toEqual(['7', null]);
	});

	it('tells the others when a listener throws, and logs it', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const heard: (string | null)[] = [];
		const stops = [
			onWatchesReplaced(() => {
				throw new Error('broken');
			}),
			onWatchesReplaced((key) => heard.push(key))
		];
		watchesReplaced('9');
		for (const stop of stops) stop();
		expect(heard).toEqual(['9']);
		expect(error).toHaveBeenCalledTimes(1);
	});
});
