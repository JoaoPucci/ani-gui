// A press of Start download in the dialog.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SettingsWait } from '$lib/play/settings-press';
import { startPress, type StartChoice } from './start-press';

const choice = fc.record<StartChoice>({
	mode: fc.constantFrom('this', 'range', 'all'),
	episode: fc.constantFrom('3', '1-12', '2-4'),
	typed: fc.boolean(),
	maxEpisode: fc.constantFrom(null, 5, 12)
});

/** A dialog that chose `first`, and `then` once `wait` is over. */
function world(first: StartChoice, wait: SettingsWait | null, then: StartChoice = first) {
	const log: string[] = [];
	let now = first;
	let said = false;
	let busy = false;
	let end!: () => void;
	const waited = new Promise<SettingsWait>((resolve) => {
		end = () => {
			now = then;
			resolve(wait!);
		};
	});
	const press = startPress({
		choice: () => now,
		wait: (counted) => {
			log.push(counted ? 'counted' : 'as pressed');
			return wait === null ? null : waited;
		},
		hold: (on) => (busy = on),
		unchecked: (say) => (said = say),
		start: (episode) => log.push(`start ${episode}`)
	});
	return {
		press,
		log,
		end: async () => {
			end();
			await new Promise((r) => setTimeout(r, 0));
		},
		starts: () => log.filter((l) => l.startsWith('start')),
		get said() {
			return said;
		},
		get busy() {
			return busy;
		}
	};
}

const goesByCount = (c: StartChoice) => c.mode === 'all' || (c.mode === 'range' && !c.typed);

describe('startPress', () => {
	it('starts the episodes pressed at once when nothing is out, All only with a count (property)', () => {
		fc.assert(
			fc.property(choice, (c) => {
				const w = world(c, null);
				void w.press.press();
				const off = c.mode === 'all' && !c.maxEpisode;
				expect(w.starts()).toEqual(off ? [] : [`start ${c.episode}`]);
				expect(w.said).toBe(off);
				expect(w.busy).toBe(false);
			})
		);
	});

	it('starts once the wait is over: the episodes pressed, or those the count now gives (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				choice,
				choice,
				fc.constantFrom<SettingsWait>('in', 'late', 'left'),
				async (first, then, came) => {
					const w = world(first, came, then);
					void w.press.press();
					expect(w.busy).toBe(true);
					expect(w.log).toEqual([goesByCount(first) ? 'counted' : 'as pressed']);
					// Pressed again meanwhile, it is one press.
					void w.press.press();
					await w.end();
					expect(w.busy).toBe(false);
					const off = first.mode === 'all' && (then.mode !== 'all' || !then.maxEpisode);
					const starts = came === 'in' && !off;
					expect(w.starts()).toEqual(
						starts ? [`start ${goesByCount(first) ? then.episode : first.episode}`] : []
					);
					expect(w.said).toBe(came === 'late' || (came === 'in' && off));
				}
			)
		);
	});

	it('starts nothing and says nothing once it is dropped, however the wait ends (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				choice,
				fc.constantFrom<SettingsWait>('in', 'late', 'left'),
				async (c, came) => {
					const w = world(c, came);
					void w.press.press();
					w.press.drop();
					expect(w.busy).toBe(false);
					await w.end();
					expect(w.starts()).toEqual([]);
					expect(w.said).toBe(false);
				}
			)
		);
	});

	it('takes back what the last press said as the next one is made', async () => {
		const c: StartChoice = { mode: 'this', episode: '3', typed: false, maxEpisode: 12 };
		const w = world(c, 'late');
		void w.press.press();
		await w.end();
		expect(w.said).toBe(true);
		w.press.drop();
		expect(w.said).toBe(false);
	});
});
