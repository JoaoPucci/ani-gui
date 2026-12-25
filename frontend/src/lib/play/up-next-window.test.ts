import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { END_SLACK_S, atVideoEnd, stepOpen, upNextShown, type UpNextState } from './up-next-window';

const LENGTH = 1420;

describe('atVideoEnd', () => {
	it('holds once the video has ended', () => {
		expect(atVideoEnd(LENGTH, LENGTH, true)).toBe(true);
		// The element's own word counts even where the length it reported is off.
		expect(atVideoEnd(LENGTH - 30, LENGTH, true)).toBe(true);
	});

	it('holds when the playhead stops just short of the length, as a stream can', () => {
		// A precaution: where a stream has less media than the length it
		// declared, the playhead can stop just short of it and `ended`
		// would never fire there.
		expect(atVideoEnd(LENGTH - 0.3, LENGTH, false)).toBe(true);
		expect(atVideoEnd(LENGTH - END_SLACK_S, LENGTH, false)).toBe(true);
		expect(atVideoEnd(LENGTH, LENGTH, false)).toBe(true);
	});

	it('does not hold in the credits, nor in the last minutes', () => {
		expect(atVideoEnd(1300, LENGTH, false)).toBe(false);
		expect(atVideoEnd(LENGTH - 60, LENGTH, false)).toBe(false);
		expect(atVideoEnd(LENGTH - END_SLACK_S - 0.1, LENGTH, false)).toBe(false);
	});

	it('decides nothing from an unknown length', () => {
		// The play page holds a length it has not learned as zero.
		expect(atVideoEnd(0, 0, false)).toBe(false);
		expect(atVideoEnd(0.5, 0, false)).toBe(false);
		expect(atVideoEnd(5000, Number.NaN, false)).toBe(false);
		expect(atVideoEnd(5000, Number.POSITIVE_INFINITY, false)).toBe(false);
	});

	it('is the ended state or the last moment of a known length, and nothing else', () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.double({ min: 1, max: 5000, noNaN: true }),
					fc.constantFrom(0, Number.NaN, Number.POSITIVE_INFINITY)
				),
				fc.double({ min: 0, max: 5000, noNaN: true }),
				fc.boolean(),
				(duration, t, ended) => {
					const known = Number.isFinite(duration) && duration > 0;
					const want = ended || (known && duration - t <= END_SLACK_S);
					expect(atVideoEnd(t, duration, ended)).toBe(want);
				}
			)
		);
	});

	it('once reached on a known length, holds for every later point', () => {
		fc.assert(
			fc.property(
				fc.double({ min: 1, max: 5000, noNaN: true }),
				fc.double({ min: 0, max: 5000, noNaN: true }),
				fc.double({ min: 0, max: 200, noNaN: true }),
				(duration, t, later) => {
					if (atVideoEnd(t, duration, false))
						expect(atVideoEnd(t + later, duration, false)).toBe(true);
				}
			)
		);
	});
});

describe('upNextShown', () => {
	const due: UpNextState = {
		card: true,
		hasNext: false,
		stepsAnswered: true,
		resumeHolding: false,
		dismissed: false,
		videoFullscreen: false,
		atEnd: true
	};

	it('shows at the end of a finale', () => {
		expect(upNextShown(due)).toBe(true);
	});

	it('does not show before the end', () => {
		expect(upNextShown({ ...due, atEnd: false })).toBe(false);
	});

	it('shows only when every condition holds', () => {
		fc.assert(
			fc.property(
				fc.record({
					card: fc.boolean(),
					hasNext: fc.boolean(),
					stepsAnswered: fc.boolean(),
					resumeHolding: fc.boolean(),
					dismissed: fc.boolean(),
					videoFullscreen: fc.boolean(),
					atEnd: fc.boolean()
				}),
				(state) => {
					const want =
						state.card &&
						state.stepsAnswered &&
						!state.hasNext &&
						!state.resumeHolding &&
						!state.dismissed &&
						!state.videoFullscreen &&
						state.atEnd;
					expect(upNextShown(state)).toBe(want);
				}
			)
		);
	});

	it('waits while the backend has not answered where the episode playing goes', () => {
		// Until it has, the step reads closed, which says nothing of
		// whether this is the entry's last episode.
		expect(upNextShown({ ...due, stepsAnswered: false })).toBe(false);
	});

	it('waits while the player still has an episode of the entry to step to', () => {
		expect(upNextShown({ ...due, hasNext: true })).toBe(false);
	});

	it('does not wait on a next episode counted for another show', () => {
		// A page whose id moved to a 12-episode show still holds the
		// counts of the 24-episode show it opened on: episode 13 "fits", but at the
		// finale this show's franchise found, the step is closed.
		expect(upNextShown({ ...due, hasNext: stepOpen(true, true, true) })).toBe(true);
	});

	it('is not drawn where only the video is fullscreen', () => {
		expect(upNextShown({ ...due, videoFullscreen: true })).toBe(false);
	});
});

describe('stepOpen', () => {
	it("closes a step counted for another show at this show's finale", () => {
		// A page whose id moved to a 12-episode show still counts the
		// 24-episode show it opened on: at the finale this show's
		// franchise found, the step to "episode 13" is not this show's.
		expect(stepOpen(true, true, true)).toBe(false);
	});

	it('leaves the step as the counts say everywhere else', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (hasNext, stale, finale) => {
				if (!(stale && finale)) expect(stepOpen(hasNext, stale, finale)).toBe(hasNext);
				else expect(stepOpen(hasNext, stale, finale)).toBe(false);
			})
		);
	});
});
