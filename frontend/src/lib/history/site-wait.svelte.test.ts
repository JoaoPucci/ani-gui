import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { SiteWait, STALL_MS, launchSite, __resetLaunchSiteForTests } from './site-wait.svelte';

// How long Home's Continue cards wait on the video site: until it is
// known down (a check failed) or stalled (a sent check out a few
// seconds), and from then on, for the rest of the launch, not at all.
// A row still waiting then is given up, and its card is drawn without
// a number.

/** A timer source the test fires by hand. */
function timers() {
	const due: { fn: () => void; ms: number; live: boolean }[] = [];
	return {
		after: (fn: () => void, ms: number) => {
			const t = { fn, ms, live: true };
			due.push(t);
			return () => {
				t.live = false;
			};
		},
		fire: () => {
			for (const t of due.splice(0)) if (t.live) t.fn();
		},
		live: () => due.filter((t) => t.live)
	};
}

function made(launch = { down: false }) {
	const t = timers();
	const given: string[] = [];
	const wait = new SiteWait({ giveUp: (row) => given.push(row), after: t.after, launch });
	return { wait, t, given, launch };
}

describe('SiteWait', () => {
	it('waits a few seconds on a sent check', () => {
		expect(STALL_MS).toBeGreaterThanOrEqual(3000);
		expect(STALL_MS).toBeLessThanOrEqual(8000);
		const { wait, t } = made();
		wait.queued('a');
		wait.sent('a');
		expect(t.live().map((x) => x.ms)).toEqual([STALL_MS]);
	});

	it('a check out past the stall gives up every row still waiting, and says so for the launch', () => {
		const { wait, t, given, launch } = made();
		wait.queued('a');
		wait.queued('b');
		wait.queued('c');
		wait.sent('a');
		wait.landed('c');
		t.fire();
		expect(given.sort()).toEqual(['a', 'b']);
		expect(wait.down).toBe(true);
		expect(launch.down).toBe(true);
	});

	it('on real time by default: a stall gives up past STALL_MS, and a check that answers in time clears its timer', () => {
		vi.useFakeTimers();
		try {
			const given: string[] = [];
			const launch = { down: false };
			const wait = new SiteWait({ giveUp: (row) => given.push(row), launch });
			wait.queued('a');
			wait.sent('a');
			wait.landed('a');
			vi.advanceTimersByTime(STALL_MS + 1);
			expect(given).toEqual([]);
			expect(launch.down).toBe(false);
			wait.queued('b');
			wait.sent('b');
			vi.advanceTimersByTime(STALL_MS + 1);
			expect(given).toEqual(['b']);
			expect(launch.down).toBe(true);
		} finally {
			vi.useRealTimers();
		}
	});

	it('a check that answers in time stops its stall', () => {
		const { wait, t, given } = made();
		wait.queued('a');
		wait.sent('a');
		wait.landed('a');
		t.fire();
		expect(given).toEqual([]);
		expect(wait.down).toBe(false);
	});

	it('a failed check gives up the rows still waiting at once', () => {
		const { wait, given } = made();
		wait.queued('a');
		wait.queued('b');
		wait.landed('a');
		wait.failed();
		expect(given).toEqual(['b']);
		expect(wait.down).toBe(true);
	});

	it('once the site is down, a row queued after is given up as it queues', () => {
		const { wait, given } = made();
		wait.failed();
		wait.queued('late');
		expect(given).toEqual(['late']);
	});

	it('a page opened after the launch found the site down waits on it no more', () => {
		const { wait, given } = made({ down: true });
		expect(wait.down).toBe(true);
		wait.queued('a');
		expect(given).toEqual(['a']);
	});

	it('gives each row up once', () => {
		const { wait, t, given } = made();
		wait.queued('a');
		wait.sent('a');
		wait.failed();
		t.fire();
		wait.failed();
		expect(given).toEqual(['a']);
	});

	it('lets a card asked without the count be kept anew as asking with it, or as drawn without a number, and nothing else', () => {
		const { wait } = made();
		wait.pin('a', 'asks-uncounted');
		wait.pin('a', 'unsure');
		expect(wait.latched('a')).toBe('unsure');
		wait.pin('a', 'asks');
		expect(wait.latched('a')).toBe('unsure');
		wait.pin('b', 'asks-uncounted');
		wait.pin('b', 'asks');
		expect(wait.latched('b')).toBe('asks');
		wait.pin('c', 'asks');
		wait.pin('c', 'unsure');
		expect(wait.latched('c')).toBe('asks');
	});

	it('keeps the first gate a row was drawn by until it is linked anew', () => {
		const { wait } = made();
		expect(wait.latched('a')).toBeUndefined();
		wait.pin('a', 'unsure');
		wait.pin('a', 'asks');
		expect(wait.latched('a')).toBe('unsure');
		wait.forget('a');
		expect(wait.latched('a')).toBeUndefined();
		wait.pin('a', 'asks-uncounted');
		expect(wait.latched('a')).toBe('asks-uncounted');
	});

	it('a forgotten row waits no more for its old check', () => {
		const { wait, t, given } = made();
		wait.queued('a');
		wait.sent('a');
		wait.forget('a');
		t.fire();
		expect(given).toEqual([]);
	});

	it('gone, it cancels its stalls and gives nothing up', () => {
		const { wait, t, given } = made();
		wait.queued('a');
		wait.sent('a');
		wait.end();
		expect(t.live()).toEqual([]);
		wait.failed();
		expect(given).toEqual([]);
	});

	it('by default, the stall is real time and the launch is the module’s', () => {
		vi.useFakeTimers();
		try {
			__resetLaunchSiteForTests();
			const given: string[] = [];
			const wait = new SiteWait({ giveUp: (row) => given.push(row) });
			wait.queued('a');
			wait.sent('a');
			vi.advanceTimersByTime(STALL_MS - 1);
			expect(given).toEqual([]);
			vi.advanceTimersByTime(1);
			expect(given).toEqual(['a']);
			expect(launchSite.down).toBe(true);
			wait.end();
		} finally {
			__resetLaunchSiteForTests();
			vi.useRealTimers();
		}
	});

	it('gives up exactly the rows queued and neither landed nor forgotten when the site goes down', () => {
		fc.assert(
			fc.property(
				fc.array(
					fc.tuple(
						fc.constantFrom('queued', 'sent', 'landed', 'forget'),
						fc.constantFrom('a', 'b', 'c', 'd')
					),
					{ maxLength: 20 }
				),
				(steps) => {
					const { wait, given } = made();
					const waiting = new Set<string>();
					for (const [step, row] of steps) {
						wait[step](row);
						if (step === 'queued') waiting.add(row);
						if (step === 'landed' || step === 'forget') waiting.delete(row);
					}
					wait.failed();
					expect(given.sort()).toEqual([...waiting].sort());
				}
			)
		);
	});
});
