// What a press of Start download waits for.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { SettingsWait } from '$lib/play/settings-press';
import { LISTING_WAIT_MS, startWait } from './start-wait';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

/** A page whose settings wait ends `settingsAt` with `came` (null: they
 *  are in), and whose listing, when they turn the audio, answers
 *  `listingTakes` after that. */
function world(p: {
	settingsAt: number | null;
	came: SettingsWait;
	listingOut: boolean;
	listingTakes: number;
}) {
	let out = p.settingsAt === null && p.listingOut;
	let here = true;
	const ask = () => {
		out = p.listingOut;
		if (out) setTimeout(() => (out = false), p.listingTakes);
	};
	if (p.settingsAt === null) ask();
	return {
		leave: () => (here = false),
		page: {
			settings: {
				wait: () =>
					p.settingsAt === null
						? null
						: new Promise<SettingsWait>((resolve) =>
								setTimeout(() => {
									if (p.came === 'in') ask();
									resolve(p.came);
								}, p.settingsAt!)
							)
			},
			listingOut: () => out,
			claim: () => () => here
		}
	};
}

const shape = fc.record({
	settingsAt: fc.option(fc.integer({ min: 0, max: 5000 }), { nil: null }),
	came: fc.constantFrom<SettingsWait>('in', 'late', 'left'),
	listingOut: fc.boolean(),
	listingTakes: fc.integer({ min: 1, max: LISTING_WAIT_MS * 2 })
});

describe('startWait', () => {
	it('answers as the settings do, and for a counted press once the listing is in or its bound has passed (property)', async () => {
		await fc.assert(
			fc.asyncProperty(shape, fc.boolean(), async (p, counted) => {
				const w = world(p);
				const wait = startWait(w.page, counted);
				const listing = counted && p.listingOut;
				if (p.settingsAt === null && !listing) {
					expect(wait).toBeNull();
					return;
				}
				let came: SettingsWait | null = null;
				void wait?.then((c) => (came = c));
				const settled = p.settingsAt === null ? 'in' : p.came;
				const listingFor =
					listing && settled === 'in' ? Math.min(p.listingTakes, LISTING_WAIT_MS) : 0;
				const endsAt = (p.settingsAt ?? 0) + listingFor;
				if (endsAt > 0) {
					await vi.advanceTimersByTimeAsync(endsAt - 1);
					expect(came).toBeNull();
				}
				// The listing's answer is read off the page once a slice.
				await vi.advanceTimersByTimeAsync(101);
				expect(came).toBe(settled);
			}),
			{ numRuns: 200 }
		);
	});

	it('answers that the viewer left while the listing was out', async () => {
		const w = world({ settingsAt: 100, came: 'in', listingOut: true, listingTakes: 5000 });
		let came: SettingsWait | null = null;
		void startWait(w.page, true)?.then((c) => (came = c));
		await vi.advanceTimersByTimeAsync(200);
		w.leave();
		await vi.advanceTimersByTimeAsync(5000);
		expect(came).toBe('left');
	});
});
