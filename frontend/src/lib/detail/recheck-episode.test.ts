import { describe, it, expect, vi, afterEach } from 'vitest';

import { recheckEpisode, type RecheckDeps } from './recheck-episode';

/** A page whose steps are recorded in order; `throws` names the steps
 *  that throw. */
function page(throws: Partial<Record<keyof RecheckDeps, boolean>> = {}, busy = false) {
	const steps: string[] = [];
	const step =
		(name: keyof RecheckDeps, then?: () => void) =>
		(...args: unknown[]) => {
			steps.push(args.length ? `${name}:${args.join(',')}` : name);
			then?.();
			if (throws[name]) throw new Error(`${name} threw`);
		};
	let held = busy;
	const deps: RecheckDeps = {
		isBusy: () => {
			steps.push('isBusy');
			if (throws.isBusy) throw new Error('isBusy threw');
			return held;
		},
		hold: step('hold', () => {
			held = true;
		}),
		request: step('request'),
		release: step('release', () => {
			held = false;
		}),
		failed: step('failed')
	};
	return { deps, steps, held: () => held };
}

afterEach(() => {
	vi.restoreAllMocks();
});

describe('recheckEpisode', () => {
	it('holds the page and sends the check', () => {
		const p = page();
		recheckEpisode(5, p.deps);
		expect(p.steps).toEqual(['isBusy', 'hold', 'request:5']);
		expect(p.held()).toBe(true);
	});

	it('leaves the page alone while another action holds it', () => {
		const p = page({}, true);
		recheckEpisode(5, p.deps);
		expect(p.steps).toEqual(['isBusy']);
	});

	it('lets the page go and says so, logged once, when the check throws as it is sent', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = page({ request: true });

		expect(() => recheckEpisode(5, p.deps)).not.toThrow();

		expect(p.steps).toEqual(['isBusy', 'hold', 'request:5', 'release', 'failed']);
		expect(p.held()).toBe(false);
		expect(error).toHaveBeenCalledTimes(1);
	});

	it('lets the page go and says so when holding it throws partway', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = page({ hold: true });

		recheckEpisode(5, p.deps);

		// The overlay may already be up: it is let go of, and no check is
		// sent behind a page that could not be held.
		expect(p.steps).toEqual(['isBusy', 'hold', 'release', 'failed']);
		expect(p.held()).toBe(false);
		expect(error).toHaveBeenCalledTimes(1);
	});

	it('still tells the viewer when letting go throws, every throw on one line', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = page({ request: true, release: true });

		recheckEpisode(5, p.deps);

		expect(p.steps).toEqual(['isBusy', 'hold', 'request:5', 'release', 'failed']);
		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0]).toHaveLength(3);
	});

	it('logs a notice that throws on the same line, and throws nothing', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = page({ request: true, failed: true });

		expect(() => recheckEpisode(5, p.deps)).not.toThrow();

		expect(p.held()).toBe(false);
		expect(error).toHaveBeenCalledTimes(1);
		expect(error.mock.calls[0]).toHaveLength(3);
	});

	it('says so and holds nothing when whether the page is held cannot be read', () => {
		const error = vi.spyOn(console, 'error').mockImplementation(() => {});
		const p = page({ isBusy: true });

		expect(() => recheckEpisode(5, p.deps)).not.toThrow();

		// Another action may hold the page: its overlay is not this
		// click's to let go of.
		expect(p.steps).toEqual(['isBusy', 'failed']);
		expect(error).toHaveBeenCalledTimes(1);
	});
});
