import { afterEach, describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import { createAutoPlayWait } from './auto-play-wait';
import type { SettingsWait } from './settings-press';

/** A settings wait the case answers: every wait asked before it is
 *  answered gets the same answer, as the page's waits on one read do. */
function settingsRead() {
	let settled = false;
	let answer!: (came: SettingsWait) => void;
	const came = new Promise<SettingsWait>((r) => (answer = r));
	return {
		wait: () => (settled ? null : came),
		land(to: SettingsWait = 'in') {
			settled = to === 'in';
			answer(to);
		}
	};
}

/** Every callback the promises above have queued, run. */
const flush = () => new Promise((r) => setTimeout(r, 0));

function harness(read = settingsRead()) {
	const busy: boolean[] = [];
	const wait = createAutoPlayWait({ wait: read.wait, busy: (b) => busy.push(b) });
	return { read, busy, wait };
}

describe('createAutoPlayWait — the switch', () => {
	it('turns at once once the settings have settled', () => {
		const { read, busy, wait } = harness();
		read.land();
		const turn = vi.fn();
		wait.press(turn, vi.fn());
		expect(turn).toHaveBeenCalledTimes(1);
		expect(busy).toEqual([]);
	});

	it('waits, busy, and turns once they are in', async () => {
		const { read, busy, wait } = harness();
		const turn = vi.fn();
		wait.press(turn, vi.fn());
		expect(turn).not.toHaveBeenCalled();
		expect(busy).toEqual([true]);
		read.land();
		await flush();
		expect(turn).toHaveBeenCalledTimes(1);
		expect(busy).toEqual([true, false]);
	});

	it('gives up past the wait, turning nothing', async () => {
		const { read, wait } = harness();
		const turn = vi.fn();
		const gaveUp = vi.fn();
		wait.press(turn, gaveUp);
		read.land('late');
		await flush();
		expect(turn).not.toHaveBeenCalled();
		expect(gaveUp).toHaveBeenCalledTimes(1);
	});

	it('does nothing, and says nothing, for a viewer who left', async () => {
		const { read, busy, wait } = harness();
		const turn = vi.fn();
		const gaveUp = vi.fn();
		wait.press(turn, gaveUp);
		read.land('left');
		await flush();
		expect(turn).not.toHaveBeenCalled();
		expect(gaveUp).not.toHaveBeenCalled();
		expect(busy).toEqual([true, false]);
	});

	it('refuses a second press while one waits', async () => {
		const { read, wait } = harness();
		const turn = vi.fn();
		wait.press(turn, vi.fn());
		wait.press(turn, vi.fn());
		read.land();
		await flush();
		expect(turn).toHaveBeenCalledTimes(1);
	});
});

describe('createAutoPlayWait — an episode that ends', () => {
	it('decides at once once the settings have settled', () => {
		const { read, wait } = harness();
		read.land();
		const decide = vi.fn();
		wait.end(decide);
		expect(decide).toHaveBeenCalledTimes(1);
	});

	it('decides once they are in, and past the wait too, but not for a viewer who left', async () => {
		for (const [to, decides] of [
			['in', 1],
			['late', 1],
			['left', 0]
		] as const) {
			const { read, wait } = harness();
			const decide = vi.fn();
			wait.end(decide);
			expect(decide).not.toHaveBeenCalled();
			read.land(to);
			await flush();
			expect(decide, to).toHaveBeenCalledTimes(decides);
		}
	});

	it('takes a press made before it, waiting with it', async () => {
		const { read, wait } = harness();
		const order: string[] = [];
		wait.press(() => order.push('turn'), vi.fn());
		wait.end(() => order.push('decide'));
		read.land();
		await flush();
		expect(order).toEqual(['turn', 'decide']);
	});

	it('takes a press made while it waits: turning auto-play off then means no step', async () => {
		const { read, wait } = harness();
		let on = true;
		const stepped: boolean[] = [];
		wait.end(() => stepped.push(on));
		wait.press(() => (on = !on), vi.fn());
		read.land();
		await flush();
		expect(stepped).toEqual([false]);
	});

	it('goes by the value as it stands when the press it waited for gave up', async () => {
		const { read, wait } = harness();
		let on = false;
		const stepped: boolean[] = [];
		wait.end(() => stepped.push(on));
		wait.press(() => (on = !on), vi.fn());
		read.land('late');
		await flush();
		expect(stepped).toEqual([false]);
	});

	it('decides once, whatever presses come before the settings land, after every one of them', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.array(fc.constantFrom('press', 'end'), { minLength: 1, maxLength: 6 }),
				fc.constantFrom<SettingsWait>('in', 'late'),
				async (steps, to) => {
					const { read, wait } = harness();
					const log: string[] = [];
					for (const step of steps) {
						if (step === 'press')
							wait.press(
								() => log.push('turn'),
								() => log.push('gave up')
							);
						else wait.end(() => log.push('decide'));
					}
					read.land(to);
					await flush();
					const ends = steps.filter((s) => s === 'end').length;
					expect(log.filter((l) => l === 'decide')).toHaveLength(ends);
					// One press waits at a time; the rest are refused.
					const presses = steps.includes('press') ? 1 : 0;
					const said = to === 'in' ? 'turn' : 'gave up';
					expect(log.filter((l) => l === said)).toHaveLength(presses);
					// Every end decides after the press that waited.
					if (presses && ends) expect(log.indexOf(said)).toBeLessThan(log.indexOf('decide'));
				}
			)
		);
	});
});

describe('createAutoPlayWait — waits that answer apart', () => {
	// Each wait on the page's settings runs its own clock from its call:
	// a press made late in an end's wait gives up after the end's.
	function waits(...answers: (Promise<SettingsWait> | null)[]) {
		const busy: boolean[] = [];
		const wait = createAutoPlayWait({
			wait: () => answers.shift() ?? null,
			busy: (b) => busy.push(b)
		});
		return { wait, busy };
	}
	function deferred() {
		let answer!: (came: SettingsWait) => void;
		const came = new Promise<SettingsWait>((r) => (answer = r));
		return { came, answer };
	}

	it('an end whose wait ran out still waits for a press made during it, then decides as that press left it', async () => {
		const ended = deferred();
		const pressed = deferred();
		const { wait } = waits(ended.came, pressed.came);
		let on = true;
		const stepped: boolean[] = [];
		const gaveUp = vi.fn();
		wait.end(() => stepped.push(on));
		wait.press(() => (on = !on), gaveUp);
		ended.answer('late');
		await flush();
		expect(stepped).toEqual([]);
		pressed.answer('late');
		await flush();
		expect(gaveUp).toHaveBeenCalledTimes(1);
		expect(stepped).toEqual([true]);
	});

	it('an end once the settings have settled waits for a press still finishing', async () => {
		const pressed = deferred();
		const { wait } = waits(pressed.came, null);
		const order: string[] = [];
		wait.press(() => order.push('turn'), vi.fn());
		wait.end(() => order.push('decide'));
		expect(order).toEqual([]);
		pressed.answer('in');
		await flush();
		expect(order).toEqual(['turn', 'decide']);
	});

	it('an end decides nothing when the press it waited for found the viewer gone', async () => {
		for (const ended of [null, Promise.resolve<SettingsWait>('in')]) {
			const pressed = deferred();
			const { wait } = waits(pressed.came, ended);
			const decide = vi.fn();
			wait.press(vi.fn(), vi.fn());
			wait.end(decide);
			pressed.answer('left');
			await flush();
			expect(decide, String(ended)).not.toHaveBeenCalled();
		}
	});
});

describe('createAutoPlayWait — a callback that throws', () => {
	afterEach(() => vi.restoreAllMocks());

	it('a busy look that throws as it lets go still leaves the switch turning and the end deciding', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const read = settingsRead();
		const wait = createAutoPlayWait({
			wait: read.wait,
			busy: (b) => {
				if (!b) throw new Error('busy');
			}
		});
		const order: string[] = [];
		wait.press(() => order.push('turn'), vi.fn());
		wait.end(() => order.push('decide'));
		read.land();
		await flush();
		expect(order).toEqual(['turn', 'decide']);
		expect(logged).toHaveBeenCalledTimes(1);
	});

	it('is logged, and neither the switch nor the end rejects', async () => {
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
		const { read, busy, wait } = harness();
		wait.press(() => {
			throw new Error('turn');
		}, vi.fn());
		wait.end(() => {
			throw new Error('decide');
		});
		read.land();
		await flush();
		expect(busy).toEqual([true, false]);
		expect(logged).toHaveBeenCalledTimes(2);
	});
});

// Every order of presses of the switch and episode ends, up to five
// before the settings settle and two after, against each way they
// settle: in (or their read failed, which the wait reports the same),
// too late, or the viewer gone. The model: one press waits at a time
// and the rest made meanwhile are refused; a press that waited turns
// the switch once the settings are in, and says it gave up when they
// came too late; every end decides once, after the press that waited,
// by the value the switch then holds, and decides nothing for a viewer
// who left. Past the settle, a press turns at once while the settings
// are in, and otherwise waits on the same outcome. The first event
// after the settle comes either once the press that waited has gone its
// way, or before it has (`at once`): a press then is refused while one
// still waits, an end waits for that press, and with none waiting a
// press that turns at once is taken by the ends still to decide.
describe('createAutoPlayWait against its model (every order)', () => {
	type Event = 'press' | 'end';
	const OUTCOMES: readonly SettingsWait[] = ['in', 'late', 'left'];

	/** Every sequence of `Event`s from `min` to `max` long. */
	function sequences(min: number, max: number): Event[][] {
		const out: Event[][] = [];
		let layer: Event[][] = [[]];
		for (let length = 0; length <= max; length += 1) {
			if (length >= min) out.push(...layer);
			layer = layer.flatMap((s) => [
				[...s, 'press'],
				[...s, 'end']
			]);
		}
		return out;
	}

	interface Seen {
		decided: boolean[];
		turns: number;
		gaveUp: number;
		busy: boolean[];
	}

	function model(
		before: readonly Event[],
		to: SettingsWait,
		after: readonly Event[],
		atOnce: boolean
	): Seen {
		let on = false;
		const seen: Seen = { decided: [], turns: 0, gaveUp: 0, busy: [] };
		const pressed = before.includes('press');
		if (pressed) seen.busy.push(true, false);
		if (pressed && to === 'in') {
			on = !on;
			seen.turns += 1;
		}
		if (pressed && to === 'late') seen.gaveUp += 1;
		// A press at once, with none waiting and the settings in, turns
		// before the ends that waited decide: they take it.
		const turnsFirst = atOnce && after[0] === 'press' && !pressed && to === 'in';
		if (turnsFirst) {
			on = !on;
			seen.turns += 1;
		}
		if (to !== 'left') for (const e of before) if (e === 'end') seen.decided.push(on);
		for (const [i, e] of after.entries()) {
			if (i === 0 && turnsFirst) continue;
			// The press that waited has not yet gone its way: one more is refused.
			if (e === 'press' && i === 0 && atOnce && pressed) continue;
			if (e === 'end') {
				if (to !== 'left') seen.decided.push(on);
			} else if (to === 'in') {
				on = !on;
				seen.turns += 1;
			} else {
				seen.busy.push(true, false);
				if (to === 'late') seen.gaveUp += 1;
			}
		}
		return seen;
	}

	const before = sequences(0, 5);
	const after = sequences(0, 2);

	it('enumerates 63 orders before the settle and 7 after', () => {
		expect([before.length, after.length]).toEqual([63, 7]);
	});

	for (const to of OUTCOMES) {
		it(`turns, gives up and decides as the model says, the settings ${to}`, async () => {
			for (const pre of before) {
				for (const post of after)
					for (const atOnce of [false, true]) {
						const { read, busy, wait } = harness();
						let on = false;
						const seen: Seen = { decided: [], turns: 0, gaveUp: 0, busy };
						const act = (e: Event) =>
							e === 'press'
								? wait.press(
										() => {
											on = !on;
											seen.turns += 1;
										},
										() => (seen.gaveUp += 1)
									)
								: wait.end(() => seen.decided.push(on));
						for (const e of pre) act(e);
						read.land(to);
						for (const [i, e] of post.entries()) {
							if (i > 0 || !atOnce) await flush();
							act(e);
						}
						await flush();
						const label = `${pre.join(' ') || '-'} | ${to} | ${atOnce ? 'at once ' : ''}${post.join(' ') || '-'}`;
						expect(seen, label).toEqual(model(pre, to, post, atOnce));
					}
			}
		});
	}
});
