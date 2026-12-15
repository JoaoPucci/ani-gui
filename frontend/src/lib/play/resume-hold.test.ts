import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { noHold, resumeStartAt, standingAt } from './resume-hold';

// A point is a position in seconds; null is no point at all.
const point = fc.option(fc.double({ min: -10, max: 10_000, noNaN: true }), { nil: null });

describe('resumeStartAt', () => {
	it("a pending recovery's point wins over the kept one", () => {
		expect(resumeStartAt(42, 600)).toBe(42);
	});

	it('the kept point when no recovery is pending', () => {
		expect(resumeStartAt(null, 600)).toBe(600);
	});

	it('nowhere to start from: no point, or a started mark at zero', () => {
		expect(resumeStartAt(null, null)).toBeNull();
		expect(resumeStartAt(null, 0)).toBeNull();
		expect(resumeStartAt(0, 600)).toBeNull();
	});

	it('is the point that decides, and only a point past zero is one', () => {
		fc.assert(
			fc.property(point, point, (recovered, kept) => {
				const decided = recovered ?? kept;
				const at = resumeStartAt(recovered, kept);
				if (decided !== null && decided > 0) expect(at).toBe(decided);
				else expect(at).toBeNull();
			})
		);
	});
});

describe('standingAt', () => {
	it('is the point a stream on its way to its resume seeks to, while the hold is on', () => {
		expect(standingAt(true, 1500, 0)).toBe(1500);
	});

	it('is the playhead once the hold is off, or with nowhere to seek to', () => {
		expect(standingAt(false, 1500, 1520)).toBe(1520);
		expect(standingAt(true, null, 12)).toBe(12);
	});

	it('reads the point only while the hold is on and there is one', () => {
		const playhead = fc.double({ min: 0, max: 10_000, noNaN: true });
		fc.assert(
			fc.property(fc.boolean(), point, playhead, (holding, resumeAt, at) => {
				expect(standingAt(holding, resumeAt, at)).toBe(
					holding && resumeAt !== null ? resumeAt : at
				);
			})
		);
	});
});

describe('noHold', () => {
	it('holds nothing: a seek moves the playhead, and release and end do nothing', () => {
		const video = { currentTime: 0 } as HTMLVideoElement;
		const hold = noHold(video);
		hold.seekTo(42);
		expect(video.currentTime).toBe(42);
		hold.release();
		hold.end();
		expect(video.currentTime).toBe(42);
	});
});
