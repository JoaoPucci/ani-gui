import { describe, expect, it, vi } from 'vitest';
import { episodeEnd } from './episode-end';
import { RESUME_MIN_S } from './watch-position';

describe('episodeEnd', () => {
	it('tells once, at the last minutes or the end, whichever comes first', () => {
		const told = vi.fn();
		const end = episodeEnd(told);
		end.saved(600, 1440);
		expect(told).not.toHaveBeenCalled();
		end.saved(1430, 1440);
		end.ended();
		end.saved(1435, 1440);
		expect(told).toHaveBeenCalledTimes(1);
	});

	it('takes a clip that ends in its first seconds for no end, until it ends', () => {
		const told = vi.fn();
		const end = episodeEnd(told);
		end.saved(RESUME_MIN_S - 1, RESUME_MIN_S);
		expect(told).not.toHaveBeenCalled();
		end.ended();
		expect(told).toHaveBeenCalledTimes(1);
	});

	it('tells nobody when nobody listens', () => {
		const end = episodeEnd();
		expect(() => end.ended()).not.toThrow();
	});
});
