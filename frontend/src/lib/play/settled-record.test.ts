// What a guessed card's player records once its settle lands late.

import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { KitsuAnimeRef } from '$lib/api';
import { createSettledRecord, settledPlay, type SettledInputs } from './settled-record';
import { sessionShow } from './session-show';

const detail = {
	id: '12553',
	canonical_title: 'Gintama.',
	episode_count: 51,
	status: 'finished'
} as KitsuAnimeRef;

const inputs = (over: Partial<SettledInputs> = {}): SettledInputs => ({
	id: '12553',
	show: detail,
	episode: 3,
	mode: 'sub',
	as: sessionShow({ id: '12553', guess: true, row: 'listing:gintama-5', linked: null }),
	guess: true,
	unverified: false,
	...over
});

describe('settledPlay', () => {
	it('records the episode playing as the show, on the card row, mirrored to the trackers', () => {
		const play = settledPlay(inputs({ version: 'uncensored', caption: 'en' }));
		expect(play).toMatchObject({
			showId: '12553',
			episode: 3,
			show: detail,
			mirror: true,
			unverified: false,
			args: {
				title: 'Gintama.',
				episode: '3',
				mode: 'sub',
				kitsu_id: '12553',
				guess_row: 'listing:gintama-5',
				guess_id: '12553',
				version: 'uncensored',
				caption: 'en'
			}
		});
	});

	it('carries an episode the session could not verify, which writes no tracker', () => {
		expect(settledPlay(inputs({ unverified: true }))?.unverified).toBe(true);
	});

	it('mirrors nothing for a session linked to another show from the player', () => {
		const as = sessionShow({ id: '12553', guess: true, row: 'listing:gintama-5', linked: '99' });
		expect(settledPlay(inputs({ as }))?.mirror).toBe(false);
	});

	it('is nothing while the show has not loaded', () => {
		expect(settledPlay(inputs({ show: null }))).toBeNull();
		expect(settledPlay(inputs({ show: { ...detail, canonical_title: '' } }))).toBeNull();
	});
});

describe('createSettledRecord', () => {
	it('says the record was made once it is, and not before', () => {
		let ready = false;
		const recorded = vi.fn();
		const settled = createSettledRecord(() => ready);
		settled.landed(false, new AbortController().signal, recorded);
		expect(recorded).not.toHaveBeenCalled();
		ready = true;
		settled.retry();
		settled.retry();
		expect(recorded).toHaveBeenCalledOnce();
	});

	it('says nothing of a record its session left before it was made', () => {
		const recorded = vi.fn();
		const session = new AbortController();
		const settled = createSettledRecord(() => false);
		settled.landed(false, session.signal, recorded);
		session.abort();
		settled.retry();
		expect(recorded).not.toHaveBeenCalled();
	});

	it('records at once when it can', () => {
		const record = vi.fn(() => true);
		createSettledRecord(record).landed(true);
		expect(record).toHaveBeenCalledExactlyOnceWith(true);
	});

	it('waits for what it needs, then records once', () => {
		let ready = false;
		const record = vi.fn(() => ready);
		const settled = createSettledRecord(record);
		settled.landed(false);
		settled.retry();
		ready = true;
		settled.retry();
		settled.retry();
		expect(record.mock.calls).toEqual([[false], [false], [false]]);
	});

	it('records nothing once the session it landed in ends', () => {
		const record = vi.fn(() => false);
		const settled = createSettledRecord(record);
		const session = new AbortController();
		settled.landed(false, session.signal);
		session.abort();
		settled.retry();
		expect(record).toHaveBeenCalledTimes(1);
	});

	it('a session that ended drops nothing a later session landed', () => {
		const record = vi.fn(() => false);
		const settled = createSettledRecord(record);
		const first = new AbortController();
		settled.landed(false, first.signal);
		settled.landed(true, new AbortController().signal);
		first.abort();
		settled.retry();
		expect(record.mock.calls).toEqual([[false], [true], [true]]);
	});

	it('records nothing before a settle lands', () => {
		const record = vi.fn(() => true);
		createSettledRecord(record).retry();
		expect(record).not.toHaveBeenCalled();
	});

	it('records at most once, whatever the order of retries and readiness', () => {
		fc.assert(
			fc.property(fc.array(fc.boolean(), { maxLength: 12 }), (readiness) => {
				let ready = false;
				let made = 0;
				const settled = createSettledRecord(() => {
					if (ready) made++;
					return ready;
				});
				settled.landed(false);
				for (const r of readiness) {
					ready = r;
					settled.retry();
				}
				const everReady = readiness.includes(true);
				expect(made).toBe(everReady ? 1 : 0);
			})
		);
	});

	it('says the record was made exactly when it was, whatever the order of retries, readiness and leaving', () => {
		type Step = { kind: 'retry'; ready: boolean } | { kind: 'leave' };
		const step = fc.oneof(
			fc.record({ kind: fc.constant('retry' as const), ready: fc.boolean() }),
			fc.record({ kind: fc.constant('leave' as const) })
		);
		fc.assert(
			fc.property(fc.array<Step>(step, { maxLength: 12 }), (steps) => {
				let ready = false;
				let made = 0;
				let told = 0;
				const session = new AbortController();
				const settled = createSettledRecord(() => {
					if (ready) made++;
					return ready;
				});
				settled.landed(false, session.signal, () => told++);
				for (const s of steps) {
					if (s.kind === 'leave') session.abort();
					else {
						ready = s.ready;
						settled.retry();
					}
				}
				expect(told).toBe(made);
				expect(told).toBeLessThanOrEqual(1);
			})
		);
	});
});

// The record gate as a state machine, every interleaving of its events
// up to six long against a reference model: the settle landing (once),
// the show's detail arriving (the page retries then), the viewer
// leaving the session, and a plain retry. The record is made once the
// settle has landed and the detail is in, unless the viewer left first;
// never twice; and the page is told exactly when it is made.
describe('createSettledRecord against its model (every interleaving)', () => {
	type Event = 'landed' | 'shown' | 'left' | 'retry';
	const EVENTS: readonly Event[] = ['landed', 'shown', 'left', 'retry'];

	/** How many records the model makes for `events`. */
	function model(events: readonly Event[]): number {
		let ready = false;
		let waiting = false;
		let left = false;
		let made = 0;
		const attempt = () => {
			if (waiting && ready) {
				made += 1;
				waiting = false;
			}
		};
		for (const e of events) {
			if (e === 'landed' && !left) {
				waiting = true;
				attempt();
			} else if (e === 'shown') {
				ready = true;
				attempt();
			} else if (e === 'left') {
				left = true;
				waiting = false;
			} else if (e === 'retry') attempt();
		}
		return made;
	}

	const sequences: Event[][] = [[]];
	for (let length = 1; length <= 6; length += 1)
		for (const prefix of sequences.filter((s) => s.length === length - 1))
			for (const e of EVENTS)
				// The settle lands once.
				if (e !== 'landed' || !prefix.includes('landed')) sequences.push([...prefix, e]);

	it('enumerates every sequence: 3^n with no settle, n·3^(n-1) with one, n up to 6', () => {
		expect(sequences.length).toBe(3098);
		expect(new Set(sequences.map((s) => s.join(' '))).size).toBe(sequences.length);
	});

	for (const unverified of [false, true]) {
		it(`records as the model says over every interleaving, unverified ${unverified}`, () => {
			for (const events of sequences) {
				let ready = false;
				const records: boolean[] = [];
				let told = 0;
				const session = new AbortController();
				const settled = createSettledRecord((asked) => {
					if (ready) records.push(asked);
					return ready;
				});
				for (const e of events) {
					if (e === 'landed') settled.landed(unverified, session.signal, () => (told += 1));
					else if (e === 'shown') {
						ready = true;
						settled.retry();
					} else if (e === 'left') session.abort();
					else settled.retry();
				}
				const expected = model(events);
				expect(records.length, events.join(' ')).toBe(expected);
				expect(told, events.join(' ')).toBe(expected);
				// The record carries the settle's own `unverified`.
				expect(
					records.every((asked) => asked === unverified),
					events.join(' ')
				).toBe(true);
			}
		});
	}
});
