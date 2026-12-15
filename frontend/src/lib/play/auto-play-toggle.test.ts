import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import type { Config } from '$lib/api';
import { createAutoPlayToggle } from './auto-play-toggle';

/** A switch over a backend whose saves land one at a time, in order,
 *  each held until released, landing or refused. */
function toggle(start: boolean) {
	let shown = start;
	let stored = start;
	let told = 0;
	const saves: { value: boolean; release: (ok: boolean) => void }[] = [];
	let chain: Promise<unknown> = Promise.resolve();
	const press = createAutoPlayToggle({
		show: (v) => (shown = v),
		save: (value) => {
			const turn = chain.then(
				() =>
					new Promise<Config>((resolve, reject) =>
						saves.push({
							value,
							release: (ok) => {
								if (!ok) return reject(new Error('refused'));
								stored = value;
								resolve({ auto_play_next: value } as Config);
							}
						})
					)
			);
			chain = turn.catch(() => {});
			return turn;
		},
		failed: () => (told += 1)
	});
	return {
		press: () => press(shown),
		saves,
		shown: () => shown,
		stored: () => stored,
		told: () => told
	};
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("the play page's auto-play switch", () => {
	it('shows the new value at once, and keeps it once saved', async () => {
		const t = toggle(false);
		const pressed = t.press();
		expect(t.shown()).toBe(true);
		await tick();
		t.saves[0].release(true);
		await pressed;
		expect(t.shown()).toBe(true);
		expect(t.told()).toBe(0);
	});

	it('whose save fails goes back to the value stored, and says so', async () => {
		const t = toggle(false);
		const pressed = t.press();
		await tick();
		t.saves[0].release(false);
		await pressed;
		expect(t.shown()).toBe(false);
		expect(t.told()).toBe(1);
	});

	it('pressed again while a save is out is answered by the later save alone', async () => {
		const t = toggle(false);
		const first = t.press();
		const second = t.press();
		expect(t.shown()).toBe(false);
		await tick();
		// The first save fails: the second, still out, answers.
		t.saves[0].release(false);
		await first;
		expect(t.told()).toBe(0);
		await tick();
		t.saves[1].release(true);
		await second;
		expect(t.shown()).toBe(false);
		expect(t.stored()).toBe(false);
	});

	it('whose latest save fails goes back to what an earlier save stored', async () => {
		const t = toggle(false);
		const first = t.press();
		const second = t.press();
		await tick();
		t.saves[0].release(true);
		await first;
		await tick();
		t.saves[1].release(false);
		await second;
		expect(t.stored()).toBe(true);
		expect(t.shown()).toBe(true);
		expect(t.told()).toBe(1);
	});

	it('shows what is stored once every save has landed or failed, whatever the presses', async () => {
		await fc.assert(
			fc.asyncProperty(
				fc.boolean(),
				fc.array(fc.record({ ok: fc.boolean(), releaseFirst: fc.boolean() }), {
					minLength: 1,
					maxLength: 6
				}),
				async (start, presses) => {
					const t = toggle(start);
					const pending: Promise<void>[] = [];
					let released = 0;
					const releaseNext = async () => {
						await tick();
						t.saves[released].release(presses[released].ok);
						released += 1;
					};
					for (const p of presses) {
						pending.push(t.press());
						if (p.releaseFirst && released < t.saves.length) await releaseNext();
					}
					while (released < presses.length) {
						await tick();
						if (released < t.saves.length) await releaseNext();
					}
					await Promise.all(pending);
					expect(t.shown()).toBe(t.stored());
				}
			),
			{ numRuns: 100 }
		);
	});
});
