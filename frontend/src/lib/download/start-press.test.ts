// A press of Start download in the dialog.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import type { SettingsWait } from '$lib/play/settings-press';
import { startPress, type StartChoice, type StartNotice } from './start-press';

const choice = fc.record<StartChoice>({
	mode: fc.constantFrom('this', 'range', 'all'),
	episode: fc.constantFrom('3', '1-12', '2-4'),
	typed: fc.boolean(),
	maxEpisode: fc.constantFrom(null, 0, 5, 12),
	refused: fc.boolean(),
	none: fc.boolean()
});

/** A dialog that chose `first`, and `then` once `wait` is over. */
function world(first: StartChoice, wait: SettingsWait | null, then: StartChoice = first) {
	const log: string[] = [];
	let now = first;
	let said: StartNotice | null = null;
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
		said: (notice) => (said = notice),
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

/** What comes of a press of `first` in a dialog that has become `then`:
 *  the episodes started, a word that it could not be checked, or
 *  nothing, where the dialog itself says what is wrong. */
function outcome(first: StartChoice, then: StartChoice): string | 'unchecked' | null {
	if (first.mode === 'this') return first.episode;
	// The dialog says the show is not there in the audio.
	if (then.none) return null;
	if (first.mode === 'all')
		return then.mode === 'all' && then.maxEpisode ? then.episode : 'unchecked';
	if (first.typed) return then.refused ? null : first.episode;
	if (then.maxEpisode === 0 || (first.maxEpisode && !then.maxEpisode)) return 'unchecked';
	// Never past the last episode now known, nor past the ones shown.
	const [from, to = from] = first.episode.split('-').map(Number);
	const last = Math.min(to, then.maxEpisode ?? to);
	return from >= last ? String(last) : `${from}-${last}`;
}

const startsOf = (came: string | null) =>
	came === null || came === 'unchecked' ? [] : [`start ${came}`];

describe('startPress', () => {
	it('starts what was pressed at once when nothing is out (property)', () => {
		fc.assert(
			fc.property(choice, (c) => {
				const w = world(c, null);
				void w.press.press();
				const came = outcome(c, c);
				expect(w.starts()).toEqual(startsOf(came));
				expect(w.said).toBe(came === 'unchecked' ? 'unchecked' : null);
				expect(w.busy).toBe(false);
			})
		);
	});

	it('starts what was pressed once the wait is over, as far as the listing then goes (property)', async () => {
		await fc.assert(
			fc.asyncProperty(
				choice,
				choice,
				fc.constantFrom<SettingsWait>('in', 'late', 'left'),
				async (first, then, ended) => {
					const w = world(first, ended, then);
					void w.press.press();
					expect(w.busy).toBe(true);
					expect(w.log).toEqual([first.mode === 'this' ? 'as pressed' : 'counted']);
					// Pressed again meanwhile, it is one press.
					void w.press.press();
					await w.end();
					expect(w.busy).toBe(false);
					const came = ended === 'in' ? outcome(first, then) : null;
					expect(w.starts()).toEqual(startsOf(came));
					// Settings that did not come in time are named as such: the
					// count was never the question.
					expect(w.said).toBe(
						ended === 'late' ? 'settings' : came === 'unchecked' ? 'unchecked' : null
					);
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
					expect(w.said).toBeNull();
				}
			)
		);
	});

	it('takes back what the last press said as the next one is made', async () => {
		const c: StartChoice = {
			mode: 'this',
			episode: '3',
			typed: false,
			maxEpisode: 12,
			refused: false
		};
		const w = world(c, 'late');
		void w.press.press();
		await w.end();
		expect(w.said).toBe('settings');
		w.press.drop();
		expect(w.said).toBeNull();
	});
});
