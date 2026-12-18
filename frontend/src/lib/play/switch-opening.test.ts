import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { placeSent, requestedEpisode, switchOpening, switchStep } from './switch-opening';

describe('switchOpening', () => {
	it("opens the card's episode, or the pick's own further along", () => {
		expect(switchOpening({ episode: null }, 2)).toEqual({ place: 2, file: null, asked: 2 });
		expect(switchOpening({ episode: 7 }, 2)).toEqual({ place: 7, file: null, asked: 7 });
	});

	it('asks for the first episode of a file the place lies inside', () => {
		const file = { episode: 1, at: 1440 };
		expect(switchOpening({ episode: null, opens: file }, 2)).toEqual({
			place: 2,
			file,
			asked: 1
		});
		expect(switchOpening({ episode: 2, opens: file }, 1)).toEqual({ place: 2, file, asked: 1 });
	});
});

describe('switchStep', () => {
	const from = { episode: 2, seconds: 74 };
	const file = { episode: 1, at: 1440 };

	it('says nothing yet while the answer is out', () => {
		expect(switchStep('pending', from)).toEqual({ own: 'pending', range: null, seconds: 74 });
	});

	it("names the card's place in a video of its own as before", () => {
		expect(switchStep({ episode: null }, from)).toEqual({ own: null, range: null, seconds: 74 });
		expect(switchStep({ episode: 7 }, from)).toEqual({
			own: { episode: '7' },
			range: null,
			seconds: 74
		});
	});

	it("names the video of several the card's place opens in, at the time in it", () => {
		// The card's 2, 74 s in, inside the pick's file of 1 and 2 that
		// begins 2 at 1440 s: "episodes 1–2 at 25:14".
		expect(switchStep({ episode: null, opens: file, holds_to: 2 }, from)).toEqual({
			own: null,
			range: '1–2',
			seconds: 1514
		});
		// The card's 1, the file's own episode: the time is the same.
		expect(switchStep({ episode: null, holds_to: 2 }, { episode: 1, seconds: 74 })).toEqual({
			own: null,
			range: '1–2',
			seconds: 74
		});
	});

	it("names the video of several the pick's own place opens in", () => {
		expect(
			switchStep({ episode: 2, opens: file, holds_to: 2 }, { episode: 1, seconds: 74 })
		).toEqual({ own: { episode: '2' }, range: '1–2', seconds: 74 });
	});

	it('names a file the place opens inside as holding the place, whatever else the answer says', () => {
		// `opens` says the place lies inside the file, past its first
		// episode: the file holds it, `holds_to` said or not.
		expect(switchStep({ episode: null, opens: file }, from)).toEqual({
			own: null,
			range: '1–2',
			seconds: 1514
		});
	});

	it('names a range exactly when the video asked for holds more, and its time from where its file begins', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
				fc.integer({ min: 1, max: 50 }),
				fc.option(fc.integer({ min: 0, max: 3000 }), { nil: null }),
				fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
				fc.integer({ min: 0, max: 1500 }),
				(own, card, at, more, seconds) => {
					const place = own ?? card;
					const opens = at === null || place < 2 ? undefined : { episode: place - 1, at };
					const asked = opens?.episode ?? place;
					const holds_to = more === null ? undefined : asked + more;
					const step = switchStep({ episode: own, opens, holds_to }, { episode: card, seconds });
					// A file the place opens inside holds the place at least.
					const last = Math.max(holds_to ?? asked, opens ? place : asked);
					const several = last > asked;
					expect(step.range).toBe(several ? `${asked}–${last}` : null);
					expect(step.seconds).toBe(several && own === null ? (opens?.at ?? 0) + seconds : seconds);
				}
			)
		);
	});
});

describe('placeSent', () => {
	const file = { episode: 1, at: 1440 };

	it("sends the later episode Continue's keeping named for the pick's own place, past the one asked", () => {
		expect(placeSent(2, 2, 1, file, 2)).toBe(2);
		// Kept for the episode asked, or none kept: nothing beside it.
		expect(placeSent(2, 1, 1, file, 2)).toBeUndefined();
		expect(placeSent(2, null, 1, file, 2)).toBeUndefined();
	});

	it("sends the card's place when it lies past where its file begins", () => {
		expect(placeSent(null, null, 1, file, 2)).toBe(2);
		// The file's own first episode, or no file: nothing beside it.
		expect(placeSent(null, null, 1, file, 1)).toBeUndefined();
		expect(placeSent(null, null, 2, null, 2)).toBeUndefined();
	});

	it("never reads the card's file for the pick's own place, nor Continue's keeping for the card's", () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
				fc.integer({ min: 1, max: 50 }),
				fc.option(fc.record({ episode: fc.integer({ min: 1, max: 50 }), at: fc.nat(3000) }), {
					nil: null
				}),
				fc.integer({ min: 1, max: 50 }),
				(own, later, asked, opens, place) => {
					const sent = placeSent(own, later, asked, opens, place);
					if (own !== null) {
						expect(sent).toBe(later !== null && later > asked ? later : undefined);
					} else {
						expect(sent).toBe(opens !== null && place > opens.episode ? place : undefined);
					}
					// Whatever is sent lies past the episode asked for, or past
					// where its file begins.
					if (sent !== undefined) expect(sent > asked || sent > (opens?.episode ?? 0)).toBe(true);
				}
			)
		);
	});
});

describe('requestedEpisode', () => {
	it("counts the card's place sent beside the file when the backend played that place itself", () => {
		expect(requestedEpisode(null, 2, 2, 1)).toBe(2);
	});

	it("counts the file's first otherwise", () => {
		// The backend played the file's first.
		expect(requestedEpisode(null, 2, 1, 1)).toBe(1);
		// Nothing was sent beside it.
		expect(requestedEpisode(null, undefined, 2, 1)).toBe(1);
		// The pick's own place is followed as Continue's play follows it.
		expect(requestedEpisode(3, 2, 2, 1)).toBe(1);
	});

	it('is the place sent or the episode asked, and the place only for the card', () => {
		fc.assert(
			fc.property(
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: null }),
				fc.option(fc.integer({ min: 1, max: 50 }), { nil: undefined }),
				fc.integer({ min: 1, max: 50 }),
				fc.integer({ min: 1, max: 50 }),
				(own, sent, played, asked) => {
					const requested = requestedEpisode(own, sent, played, asked);
					expect([sent, asked]).toContain(requested);
					if (own !== null || sent === undefined || played !== sent) {
						expect(requested).toBe(asked);
					}
				}
			)
		);
	});
});
