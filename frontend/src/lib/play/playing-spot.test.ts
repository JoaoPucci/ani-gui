import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	cardPress,
	pickerHeld,
	playingSpot,
	nextPress,
	pointInFile,
	previousPress,
	streamStateOf,
	veilResumeTime,
	type PressAt,
	type StreamState
} from './playing-spot';
import type { ServedFile } from './file-place';

const JOINED = { covers: 2, split: 1440 };

describe('playingSpot', () => {
	it('names the episode the file was opened for before the split, and the later one past it', () => {
		expect(playingSpot({ episode: 1, served: JOINED, point: 1439, held: null })).toEqual({
			episode: 1,
			seconds: 1439
		});
		expect(playingSpot({ episode: 1, served: JOINED, point: 1440, held: null })).toEqual({
			episode: 2,
			seconds: 0
		});
		expect(playingSpot({ episode: 1, served: JOINED, point: 1500, held: null })).toEqual({
			episode: 2,
			seconds: 60
		});
	});

	it("stays on the file's episode when its split is not known, or it holds that episode alone", () => {
		for (const served of [
			{ covers: 2, split: null },
			{ covers: null, split: null },
			{ covers: 1, split: 1440 }
		]) {
			expect(playingSpot({ episode: 1, served, point: 2000, held: null })).toEqual({
				episode: 1,
				seconds: 2000
			});
		}
	});

	it('names the place the picker holds while it is open, wherever the point is', () => {
		const held = { episode: 2, seconds: 60 };
		expect(playingSpot({ episode: 1, served: JOINED, point: 10, held })).toEqual(held);
		// In a file of its episode alone, a place the picker opened at in it.
		const own = { episode: 1, seconds: 60 };
		expect(
			playingSpot({ episode: 1, served: { covers: null, split: null }, point: 10, held: own })
		).toBe(own);
	});

	it('names the file on screen, not a place the picker holds in another file, as after a step under it', () => {
		// The picker opened at 1, 60 s in; auto-play then stepped to 3.
		const held = { episode: 1, seconds: 60 };
		expect(playingSpot({ episode: 3, served: JOINED, point: 10, held })).toEqual({
			episode: 3,
			seconds: 10
		});
		expect(
			playingSpot({ episode: 2, served: { covers: null, split: null }, point: 10, held })
		).toEqual({ episode: 2, seconds: 10 });
	});

	it('names the place the picker holds exactly while it lies in the file on screen', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.boolean(),
				fc.integer({ min: -3, max: 3 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, split, joined, d, point) => {
					const heldEpisode = episode + d;
					fc.pre(heldEpisode >= 1);
					const served = joined ? { covers: episode + 1, split } : { covers: null, split: null };
					const held = { episode: heldEpisode, seconds: 60 };
					const spot = playingSpot({ episode, served, point, held });
					const inFile = heldEpisode === episode || (joined && heldEpisode === episode + 1);
					expect(spot).toEqual(inFile ? held : playingSpot({ episode, served, point, held: null }));
				}
			)
		);
	});

	it('is in the later episode exactly from the split on, and back in the first before it', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, more, split, point) => {
					const spot = playingSpot({
						episode,
						served: { covers: episode + more, split },
						point,
						held: null
					});
					if (point >= split) {
						expect(spot).toEqual({ episode: episode + more, seconds: point - split });
					} else {
						expect(spot).toEqual({ episode, seconds: point });
					}
				}
			)
		);
	});

	it("never moves off the file's episode where the file is not known to hold a later one", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.option(fc.integer({ min: 0, max: 400 }), { nil: null }),
				fc.option(fc.integer({ min: 0, max: 3000 }), { nil: null }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, covers, split, point) => {
					fc.pre(covers === null || split === null || covers <= episode);
					expect(playingSpot({ episode, served: { covers, split }, point, held: null })).toEqual({
						episode,
						seconds: point
					});
				}
			)
		);
	});
});

describe('cardPress', () => {
	const at = (
		point: number,
		served: ServedFile = JOINED,
		stream: StreamState = 'live',
		current?: number
	): PressAt => {
		const spot = playingSpot({ episode: 1, served, point, held: null });
		return { episode: 1, served, spot, current: current ?? spot.episode, stream };
	};

	it('does nothing for the episode playing, on either side of the split', () => {
		expect(cardPress(1, at(100))).toEqual({ kind: 'playing' });
		expect(cardPress(2, at(1500))).toEqual({ kind: 'playing' });
	});

	it('seeks within the file to where the other episode it holds begins', () => {
		expect(cardPress(2, at(100))).toEqual({ kind: 'seek', to: 1440 });
		expect(cardPress(1, at(1500))).toEqual({ kind: 'seek', to: 0 });
	});

	it('does nothing for the card marked current, where the strip draws the file as one card', () => {
		// Past the split the spot is in 2, and the file's one card, 1's,
		// stands for it and is marked "Now playing".
		expect(cardPress(1, at(1500, JOINED, 'live', 1))).toEqual({ kind: 'playing' });
	});

	it('waits, doing nothing, for a press within the file while the stream is starting', () => {
		expect(cardPress(2, at(100, JOINED, 'starting'))).toEqual({ kind: 'wait' });
		expect(cardPress(1, at(1500, JOINED, 'starting'))).toEqual({ kind: 'wait' });
		expect(cardPress(1, at(100, JOINED, 'starting'))).toEqual({ kind: 'playing' });
		expect(cardPress(3, at(100, JOINED, 'starting'))).toEqual({ kind: 'play' });
	});

	it('brings the viewer back to the stream, where the other episode the file holds begins, while it is handed to another player', () => {
		expect(cardPress(2, at(100, JOINED, 'away'))).toEqual({ kind: 'back', to: 1440 });
		expect(cardPress(1, at(1500, JOINED, 'away'))).toEqual({ kind: 'back', to: 0 });
		expect(cardPress(2, at(1500, JOINED, 'away'))).toEqual({ kind: 'playing' });
		expect(cardPress(3, at(1500, JOINED, 'away'))).toEqual({ kind: 'play' });
	});

	it('plays any other episode', () => {
		expect(cardPress(3, at(100))).toEqual({ kind: 'play' });
		expect(cardPress(3, at(1500))).toEqual({ kind: 'play' });
	});

	it("plays the next episode where the file is not known to hold it, and does nothing for the file's own", () => {
		for (const served of [
			{ covers: 2, split: null },
			{ covers: null, split: null }
		]) {
			expect(cardPress(1, at(2000, served))).toEqual({ kind: 'playing' });
			expect(cardPress(2, at(2000, served))).toEqual({ kind: 'play' });
		}
	});

	it('does nothing for the card the spot names, seeks for the other one the file holds, and plays the rest', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, more, split, point) => {
					const served = { covers: episode + more, split };
					const spot = playingSpot({ episode, served, point, held: null });
					// Every card around the file's: the two it holds, the ones
					// between them, and the ones either side.
					for (let n = Math.max(1, episode - 2); n <= episode + more + 2; n++) {
						const press = cardPress(n, {
							episode,
							served,
							spot,
							current: spot.episode,
							stream: 'live'
						});
						if (n === spot.episode) expect(press).toEqual({ kind: 'playing' });
						else if (n === episode) expect(press).toEqual({ kind: 'seek', to: 0 });
						else if (n === episode + more) expect(press).toEqual({ kind: 'seek', to: split });
						else expect(press).toEqual({ kind: 'play' });
					}
				}
			)
		);
	});
});

describe('previousPress', () => {
	const spotAt = (point: number, served: ServedFile = JOINED) =>
		playingSpot({ episode: 1, served, point, held: null });

	it("goes back to the file's start from the later episode it holds, within the stream", () => {
		expect(previousPress({ episode: 1, spot: spotAt(1500), stream: 'live' })).toEqual({
			kind: 'seek',
			to: 0
		});
	});

	it('does nothing while the stream is starting, and brings the viewer back to its start while it is away', () => {
		expect(previousPress({ episode: 1, spot: spotAt(1500), stream: 'starting' })).toEqual({
			kind: 'wait'
		});
		expect(previousPress({ episode: 1, spot: spotAt(1500), stream: 'away' })).toEqual({
			kind: 'back',
			to: 0
		});
	});

	it("is none in the file's own episode, and where nothing later is known, in any state", () => {
		for (const stream of ['live', 'starting', 'away'] as const) {
			expect(previousPress({ episode: 1, spot: spotAt(100), stream })).toBeNull();
			expect(
				previousPress({ episode: 1, spot: spotAt(1500, { covers: 2, split: null }), stream })
			).toBeNull();
		}
	});

	it("moves to the file's start exactly where the spot is past the split, as the stream stands", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, more, split, point) => {
					const spot = playingSpot({
						episode,
						served: { covers: episode + more, split },
						point,
						held: null
					});
					const moves = {
						live: { kind: 'seek', to: 0 },
						starting: { kind: 'wait' },
						away: { kind: 'back', to: 0 }
					} as const;
					for (const stream of ['live', 'starting', 'away'] as const) {
						expect(previousPress({ episode, spot, stream })).toEqual(
							point >= split ? moves[stream] : null
						);
					}
				}
			)
		);
	});
});

describe('cardPress, in any state of the stream', () => {
	it('seeks only while the stream is live, waits while it starts, brings the viewer back while it is away, and never plays the card marked current', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1000, max: 2000 }),
				fc.double({ min: 0, max: 4000, noNaN: true }),
				(episode, split, point) => {
					const served = { covers: episode + 1, split };
					const spot = playingSpot({ episode, served, point, held: null });
					// Every state, both strip shapes, and every card around the
					// file's, each time.
					for (const stream of ['live', 'starting', 'away'] as const) {
						for (const oneCard of [false, true]) {
							const current = oneCard ? episode : spot.episode;
							for (let n = Math.max(1, episode - 2); n <= episode + 3; n++) {
								const press = cardPress(n, { episode, served, spot, current, stream });
								if (n === current || n === spot.episode) expect(press).toEqual({ kind: 'playing' });
								else if (n === episode || n === episode + 1) {
									const to = n === episode ? 0 : split;
									if (stream === 'live') expect(press).toEqual({ kind: 'seek', to });
									else if (stream === 'away') expect(press).toEqual({ kind: 'back', to });
									else expect(press).toEqual({ kind: 'wait' });
								} else expect(press).toEqual({ kind: 'play' });
							}
						}
					}
				}
			)
		);
	});
});

describe('streamStateOf', () => {
	it('is live once the stream is there, and away while handed to another player', () => {
		expect(streamStateOf({ handedOff: false, holding: false, heading: null })).toBe('live');
		expect(streamStateOf({ handedOff: true, holding: false, heading: null })).toBe('away');
	});

	it('is starting while the resume hold is up or the resume seek has not landed, handed off or not', () => {
		for (const handedOff of [false, true]) {
			expect(streamStateOf({ handedOff, holding: true, heading: null })).toBe('starting');
			expect(streamStateOf({ handedOff, holding: false, heading: 1740 })).toBe('starting');
			expect(streamStateOf({ handedOff, holding: false, heading: 0 })).toBe('starting');
		}
	});

	it('is starting exactly while a resume is to come, else away exactly while handed off', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.boolean(),
				fc.option(fc.double({ min: 0, max: 6000, noNaN: true }), { nil: null }),
				(handedOff, holding, heading) => {
					const state = streamStateOf({ handedOff, holding, heading });
					if (holding || heading !== null) expect(state).toBe('starting');
					else expect(state).toBe(handedOff ? 'away' : 'live');
				}
			)
		);
	});
});

describe('nextPress', () => {
	const spotAt = (point: number, served: ServedFile = JOINED) =>
		playingSpot({ episode: 1, served, point, held: null });

	it('goes on to where the later episode the file holds begins, within the stream, as it stands', () => {
		const at = { episode: 1, served: JOINED, spot: spotAt(100) };
		expect(nextPress({ ...at, stream: 'live' })).toEqual({
			episode: 2,
			move: { kind: 'seek', to: 1440 }
		});
		expect(nextPress({ ...at, stream: 'starting' })).toEqual({
			episode: 2,
			move: { kind: 'wait' }
		});
		expect(nextPress({ ...at, stream: 'away' })).toEqual({
			episode: 2,
			move: { kind: 'back', to: 1440 }
		});
	});

	it('is none past the split, and where nothing later is known, in any state', () => {
		for (const stream of ['live', 'starting', 'away'] as const) {
			expect(nextPress({ episode: 1, served: JOINED, spot: spotAt(1500), stream })).toBeNull();
			for (const served of [
				{ covers: 2, split: null },
				{ covers: null, split: null },
				{ covers: 1, split: 1440 }
			]) {
				expect(nextPress({ episode: 1, served, spot: spotAt(100, served), stream })).toBeNull();
			}
		}
	});

	it('moves to the later episode exactly where the spot is before the split, as the stream stands', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, more, split, point) => {
					const served = { covers: episode + more, split };
					const spot = playingSpot({ episode, served, point, held: null });
					const moves = {
						live: { kind: 'seek', to: split },
						starting: { kind: 'wait' },
						away: { kind: 'back', to: split }
					} as const;
					for (const stream of ['live', 'starting', 'away'] as const) {
						expect(nextPress({ episode, served, spot, stream })).toEqual(
							point < split ? { episode: episode + more, move: moves[stream] } : null
						);
					}
				}
			)
		);
	});
});

describe('pointInFile', () => {
	it("is the point read in the file's own stream", () => {
		expect(pointInFile({ episode: 5, readIn: 5, point: 2000 })).toBe(2000);
	});

	it("is the file's start while the point was read in another episode's stream, or none", () => {
		// Across a step from 1 to 5, the playhead is 1's until 5's stream
		// attaches: 2000 s into the file of 5 and 6 would be 6.
		expect(pointInFile({ episode: 5, readIn: 1, point: 2000 })).toBe(0);
		expect(pointInFile({ episode: 5, readIn: null, point: 2000 })).toBe(0);
	});

	it("never names past the file's own episode from a point read in another stream", () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.option(fc.integer({ min: 1, max: 200 }), { nil: null }),
				fc.integer({ min: 1, max: 3000 }),
				fc.double({ min: 0, max: 6000, noNaN: true }),
				(episode, readIn, split, point) => {
					const at = pointInFile({ episode, readIn, point });
					const spot = playingSpot({
						episode,
						served: { covers: episode + 1, split },
						point: at,
						held: null
					});
					if (readIn === episode) expect(at).toBe(point);
					else expect(spot).toEqual({ episode, seconds: 0 });
				}
			)
		);
	});
});

describe('veilResumeTime', () => {
	it('is the time into the episode the resume point is in', () => {
		expect(veilResumeTime({ episode: 1, served: JOINED, point: 1740 })).toBe(300);
		expect(veilResumeTime({ episode: 1, served: JOINED, point: 600 })).toBe(600);
	});

	it('is none with no point, and at the start of the later episode, which the stream opens at, not resumes at', () => {
		expect(veilResumeTime({ episode: 1, served: JOINED, point: null })).toBeNull();
		// Continue opens the file where 2 begins: episode 2 from its start,
		// as a file of 2 alone opens with nothing to resume.
		expect(veilResumeTime({ episode: 1, served: JOINED, point: 1440 })).toBeNull();
	});

	it("is none within an episode's first second, which reads as 0:00", () => {
		expect(veilResumeTime({ episode: 1, served: JOINED, point: 1440.4 })).toBeNull();
		expect(veilResumeTime({ episode: 1, served: JOINED, point: 1441 })).toBe(1);
	});

	it('is the point itself in a file that says nothing of a later episode, as with the switch off', () => {
		const alone = { covers: null, split: null };
		expect(veilResumeTime({ episode: 1, served: alone, point: 1740 })).toBe(1740);
		expect(veilResumeTime({ episode: 1, served: alone, point: 0.5 })).toBeNull();
	});

	it('is a time a second or more into an episode, or none, in a joined file or not', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 200 }),
				fc.integer({ min: 1, max: 3000 }),
				fc.option(fc.double({ min: 0, max: 6000, noNaN: true }), { nil: null }),
				fc.boolean(),
				(episode, split, point, joined) => {
					const served = joined ? { covers: episode + 1, split } : { covers: null, split: null };
					const time = veilResumeTime({ episode, served, point });
					if (point === null) {
						expect(time).toBeNull();
					} else {
						const seconds = joined && point >= split ? point - split : point;
						expect(time).toBe(seconds >= 1 ? seconds : null);
					}
				}
			)
		);
	});
});

describe('pickerHeld', () => {
	const place = { episode: 2, seconds: 60 };

	it('is the place the picker opened at, while it is open on the file it opened in', () => {
		expect(pickerHeld({ open: true, place, openedIn: '7158#1', file: '7158#1' })).toBe(place);
	});

	it('is none once the file on screen is another, as after a step under the picker or a move back to a file that holds the same episode', () => {
		expect(pickerHeld({ open: true, place, openedIn: '7158#1', file: '7158#3' })).toBeNull();
		expect(pickerHeld({ open: true, place, openedIn: '7158#2', file: '7158#1' })).toBeNull();
	});

	it('is none while the picker is closed', () => {
		expect(pickerHeld({ open: false, place, openedIn: '7158#1', file: '7158#1' })).toBeNull();
	});

	it('holds the place exactly when the picker is open on the file it opened in', () => {
		fc.assert(
			fc.property(
				fc.boolean(),
				fc.option(fc.record({ episode: fc.integer({ min: 1, max: 200 }), seconds: fc.nat() }), {
					nil: null
				}),
				fc.integer({ min: 1, max: 5 }),
				fc.integer({ min: 1, max: 5 }),
				(open, held, opened, now) => {
					const at = pickerHeld({ open, place: held, openedIn: `s#${opened}`, file: `s#${now}` });
					expect(at).toBe(open && opened === now ? held : null);
				}
			)
		);
	});
});
