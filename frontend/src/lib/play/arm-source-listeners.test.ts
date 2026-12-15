// @vitest-environment happy-dom
//
// The orchestration wires real listeners on a real element, so the
// specs run against happy-dom and the module's actual collaborators
// (the shared machine, the recovery carrier, a page's source scope
// and a position store), reset around each case.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { armSourceScopedListeners } from './arm-source-listeners';
import { playingSpot } from './playing-spot';
import { recoveryResume } from './resume-after-recovery';
import { stallMachine } from './stall-machine';
import { createSourceScope, type SourceScope } from './source-scope';
import {
	clearRowPositions,
	readKept,
	readPosition,
	savePosition,
	type PositionStorage
} from './watch-position';

const hostSlow = {
	err: { source: 'hls', type: 'networkError', details: 'fragLoadTimeOut' } as const,
	hasAutoRetried: false
};

let video: HTMLVideoElement;
let scope: SourceScope;
let positions: PositionStorage;

function arm(showId: string, episode: number) {
	armSourceScopedListeners({ video, showId, episode, scope, positions });
}

function playAt(seconds: number, duration = 1420) {
	Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
	video.currentTime = seconds;
}

beforeEach(() => {
	stallMachine.reset();
	recoveryResume.consume('drain', 0);
	video = document.createElement('video');
	scope = createSourceScope();
	const data = new Map<string, string>();
	positions = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
});

afterEach(() => {
	scope.flush();
	stallMachine.reset();
});

describe('armSourceScopedListeners', () => {
	it('seeks back on metadata when a matching capture is pending', () => {
		recoveryResume.capture('show-a', 6, 432.5);
		arm('show-a', 6);
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(432.5);
	});

	it('says the stream starts where it resumes: a recovery, else the kept point, else nowhere', () => {
		const start = (showId: string, episode: number) =>
			armSourceScopedListeners({ video, showId, episode, scope, positions }).startAt;
		savePosition('show-a', 6, 600, 1420, positions);
		recoveryResume.capture('show-a', 6, 432.5);
		expect(start('show-a', 6)).toBe(432.5);
		expect(start('show-a', 6)).toBe(600);
		savePosition('show-a', 7, 0, 1420, positions);
		expect(start('show-a', 7)).toBeNull();
		expect(start('show-a', 8)).toBeNull();
	});

	it('starts a place kept in a joined file where the file served holds it', () => {
		// Kept 5 minutes into episode 2 of a file of 1 and 2, 2 at 24:00.
		const holds = { last: 2, split: 1440 };
		const start = (served: { covers: number | null; split: number | null }) =>
			armSourceScopedListeners({ video, showId: 'g', episode: 1, scope, positions, served })
				.startAt;
		savePosition('g', 1, 1740, 2868, positions, null, holds);
		// Another source's file of 1 and 2, its 2 at 25:00.
		expect(start({ covers: 2, split: 1500 })).toBe(1800);
		// A file of 1 alone holds no place in 2: it starts at its top.
		expect(start({ covers: 1, split: null })).toBeNull();
		// A play that cannot say: the file kept.
		expect(start({ covers: null, split: null })).toBe(1740);
	});

	it('opens a recovery inside a joined file at its place in the replacement for episode 2', () => {
		// Thirty minutes into a file of episodes 1 and 2, the second
		// beginning at 24:00: the replacement's play moved to episode 2,
		// in a file of its own, which opens six minutes in.
		recoveryResume.capture('show-a', 1, 1800, { last: 2, split: 1440 });
		armSourceScopedListeners({
			video,
			showId: 'show-a',
			episode: 2,
			scope,
			positions,
			served: { covers: 2, split: null }
		});
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(360);
	});

	describe('a joined file rewound after its end recorded the later episode', () => {
		// A file of episodes 1 and 2, the second beginning at 24:00, 48
		// minutes long. Its end, the last 90 seconds reached, records 2
		// watched; a place kept after that has to be found under 2, which
		// Continue reads.
		const armJoined = (onFinished = vi.fn()) => {
			armSourceScopedListeners({
				video,
				showId: 'g',
				episode: 1,
				scope,
				positions,
				served: { covers: 2, split: 1440 },
				onFinished
			});
			playAt(0, 2880);
			video.dispatchEvent(new Event('loadedmetadata'));
			return onFinished;
		};

		it('keeps a place rewound into episode 2 under 2 too', () => {
			const onFinished = armJoined();
			playAt(2800, 2880);
			video.dispatchEvent(new Event('pause'));
			expect(onFinished).toHaveBeenCalledOnce();
			playAt(1800, 2880);
			video.dispatchEvent(new Event('pause'));
			expect(readPosition('g', 2, positions)).toBe(360);
			expect(readKept('g', 1, positions)?.seconds).toBe(1800);
		});

		it('keeps none under 2 for a place rewound into episode 1, nor one in its last minutes', () => {
			armJoined();
			playAt(2800, 2880);
			video.dispatchEvent(new Event('pause'));
			playAt(1800, 2880);
			video.dispatchEvent(new Event('pause'));
			playAt(600, 2880);
			video.dispatchEvent(new Event('pause'));
			expect(readPosition('g', 2, positions)).toBeNull();
			playAt(1800, 2880);
			video.dispatchEvent(new Event('pause'));
			playAt(2850, 2880);
			video.dispatchEvent(new Event('pause'));
			expect(readPosition('g', 2, positions)).toBeNull();
		});

		it('keeps nothing under 2 before the end: the place is in the file kept for 1', () => {
			armJoined();
			playAt(1800, 2880);
			video.dispatchEvent(new Event('pause'));
			expect(readPosition('g', 2, positions)).toBeNull();
		});
	});

	it('keeps a point in a joined file with what the file holds after the episode', () => {
		armSourceScopedListeners({
			video,
			showId: 'g',
			episode: 1,
			scope,
			positions,
			served: { covers: 2, split: 1500 }
		});
		playAt(0, 2868);
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(1800, 2868);
		video.dispatchEvent(new Event('pause'));
		expect(readKept('g', 1, positions)).toEqual({
			seconds: 1800,
			holds: { last: 2, split: 1500 }
		});
		scope.flush();
		armSourceScopedListeners({
			video,
			showId: 'g',
			episode: 1,
			scope,
			positions,
			served: { covers: 1, split: null }
		});
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(600, 1440);
		video.dispatchEvent(new Event('pause'));
		expect(readKept('g', 1, positions)).toEqual({ seconds: 600 });
	});

	it('ends a resume hold when told, starting nothing, and is harmless with no hold', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		const holds: boolean[] = [];
		const play = vi.fn(() => Promise.resolve());
		video.play = play as unknown as HTMLVideoElement['play'];
		const held = armSourceScopedListeners({
			video,
			showId: 'show-a',
			episode: 6,
			scope,
			positions,
			onResumeHold: (h) => holds.push(h)
		});
		expect(holds).toEqual([true]);
		held.endHold();
		expect(holds).toEqual([true, false]);
		expect(play).not.toHaveBeenCalled();

		const none = armSourceScopedListeners({
			video,
			showId: 'show-b',
			episode: 1,
			scope,
			positions
		});
		expect(none.startAt).toBeNull();
		expect(() => none.endHold()).not.toThrow();
	});

	it('arms no seek without a capture, and consumes mismatches', () => {
		recoveryResume.capture('show-a', 6, 432.5);
		arm('show-b', 6);
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(0);
		// The mismatch consumed the capture — it cannot leak forward.
		expect(recoveryResume.consume('show-a', 6)).toBeNull();
	});

	it('marks the machine proven when playback actually starts', () => {
		// The signal is the element's `playing` event — frames
		// rendered, so on a fresh source the network delivered. A
		// timeupdate alone proves nothing: the resume seek emits one
		// at the old timestamp before the new stream has produced a
		// single frame. Contract sharpened in this red: the previous
		// spec proved via timeupdate and let exactly that false
		// positive through.
		arm('show-a', 6);
		video.currentTime = 300;
		video.dispatchEvent(new Event('timeupdate'));
		expect(stallMachine.failure(hostSlow)).toEqual({ act: 'recover' });
		stallMachine.reset();
		video.dispatchEvent(new Event('playing'));
		expect(stallMachine.failure(hostSlow)).toEqual({ act: 'nudge', toast: true });
	});

	it('the resume seek does not prove the fresh stream', () => {
		// Recovery resumes at minutes in; the seek assigns the old
		// timestamp and the element fires timeupdate. If the
		// replacement URL is immediately dead, its stall must take
		// the startup path — recover — not spend nudges the stream
		// never earned.
		recoveryResume.capture('show-a', 6, 432.5);
		arm('show-a', 6);
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(432.5);
		video.dispatchEvent(new Event('timeupdate'));
		expect(stallMachine.failure(hostSlow)).toEqual({ act: 'recover' });
	});

	it('the next attach flushes the previous listeners away', () => {
		// The attach path flushes the page's source scope before
		// arming its own — the scope is additive, because a source
		// owns more than one cleanup (its engine too).
		recoveryResume.capture('show-a', 6, 432.5);
		arm('show-a', 6);
		scope.flush();
		arm('show-a', 7);
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(0);
	});

	it('seeks to where the episode was left when no recovery is pending', () => {
		savePosition('show-a', 6, 612.5, 1420, positions);
		arm('show-a', 6);
		playAt(0);
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(612.5);
	});

	it("a switch's carried 0:00 wins over the saved position, with nothing to seek or hold", () => {
		savePosition('show-a', 6, 600, 1420, positions);
		recoveryResume.carry('show-a', 6, 0);
		const start = armSourceScopedListeners({
			video,
			showId: 'show-a',
			episode: 6,
			scope,
			positions
		});
		expect(start.startAt).toBeNull();
		playAt(0);
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(0);
	});

	it("a pending recovery's position wins over the saved one", () => {
		savePosition('show-a', 6, 612.5, 1420, positions);
		recoveryResume.capture('show-a', 6, 700);
		arm('show-a', 6);
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(video.currentTime).toBe(700);
	});

	it('remembers where playback is as it plays, and where it was left', () => {
		arm('show-a', 6);
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(300);
		video.dispatchEvent(new Event('timeupdate'));
		expect(readPosition('show-a', 6, positions)).toBe(300);
		playAt(302);
		video.dispatchEvent(new Event('timeupdate'));
		// Not written on every tick.
		expect(readPosition('show-a', 6, positions)).toBe(300);
		playAt(303.5);
		video.dispatchEvent(new Event('pause'));
		expect(readPosition('show-a', 6, positions)).toBe(303.5);
		playAt(310);
		scope.flush();
		expect(readPosition('show-a', 6, positions)).toBe(310);
	});

	it('a source left before its metadata loaded keeps the saved position', () => {
		// Leaving while the stream is still opening has the element at
		// zero; writing that would forget where the episode was left.
		savePosition('show-a', 6, 612.5, 1420, positions);
		arm('show-a', 6);
		video.currentTime = 0;
		scope.flush();
		expect(readPosition('show-a', 6, positions)).toBe(612.5);
	});

	it('an episode played to its end is forgotten', () => {
		savePosition('show-a', 6, 612.5, 1420, positions);
		arm('show-a', 6);
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(1420);
		video.dispatchEvent(new Event('ended'));
		expect(readPosition('show-a', 6, positions)).toBeNull();
	});

	describe('an episode that played to its end', () => {
		// Ending forgets the episode; nothing the source does on its way
		// out — a pause, the flush when the next stream attaches or the
		// page leaves — may write it back, whatever the length says.
		function playToEnd(duration: number) {
			savePosition('show-a', 6, 612.5, Number.NaN, positions);
			arm('show-a', 6);
			Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
			video.currentTime = 0;
			video.dispatchEvent(new Event('loadedmetadata'));
			video.dispatchEvent(new Event('durationchange'));
			video.currentTime = Number.isFinite(duration) ? duration : 1420;
			video.dispatchEvent(new Event('ended'));
		}

		it('stays forgotten when its stream is left, with a known length', () => {
			playToEnd(1420);
			video.dispatchEvent(new Event('pause'));
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBeNull();
		});

		it('stays forgotten when its stream is left, with a length never known', () => {
			// No kept point to wait on: a started mark opens at once.
			arm('show-a', 6);
			Object.defineProperty(video, 'duration', {
				configurable: true,
				get: () => Number.POSITIVE_INFINITY
			});
			video.dispatchEvent(new Event('loadedmetadata'));
			video.currentTime = 1420;
			video.dispatchEvent(new Event('ended'));
			video.dispatchEvent(new Event('pause'));
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBeNull();
		});

		it('stays forgotten when the clip ends in its first seconds', () => {
			arm('show-a', 6);
			Object.defineProperty(video, 'duration', { configurable: true, get: () => 10 });
			video.dispatchEvent(new Event('loadedmetadata'));
			video.currentTime = 10;
			video.dispatchEvent(new Event('ended'));
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBeNull();
		});

		it('is kept again once playback resumes on the same stream', () => {
			arm('show-a', 6);
			Object.defineProperty(video, 'duration', {
				configurable: true,
				get: () => Number.POSITIVE_INFINITY
			});
			video.dispatchEvent(new Event('loadedmetadata'));
			video.currentTime = 1420;
			video.dispatchEvent(new Event('ended'));
			video.currentTime = 300;
			video.dispatchEvent(new Event('playing'));
			video.dispatchEvent(new Event('timeupdate'));
			expect(readPosition('show-a', 6, positions)).toBe(300);
			video.currentTime = 320;
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBe(320);
		});
	});

	it('a flushed source writes nothing more', () => {
		arm('show-a', 6);
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(300);
		scope.flush();
		playAt(900);
		video.dispatchEvent(new Event('pause'));
		expect(readPosition('show-a', 6, positions)).toBe(300);
	});

	describe('a kept point saved while the length was unknown', () => {
		// A point saved while the stream's length was not known escapes
		// the finished cutoff. The visit that learns the length is the
		// first that can apply it: a point in the last 90 seconds is
		// finished, so it is forgotten and not sought to.
		function metadataWith(duration: number) {
			Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
			video.currentTime = 0;
			video.dispatchEvent(new Event('loadedmetadata'));
		}

		it('is forgotten, not sought to, once the length shows it in the last 90 seconds', () => {
			savePosition('show-a', 6, 1400, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(1420);
			expect(video.currentTime).toBe(0);
			expect(readPosition('show-a', 6, positions)).toBeNull();
		});

		it('is sought to when the length shows it short of the end', () => {
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(1420);
			expect(video.currentTime).toBe(600);
			expect(readPosition('show-a', 6, positions)).toBe(600);
		});

		function durationBecomes(duration: number) {
			Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
			video.dispatchEvent(new Event('durationchange'));
		}

		it('waits for a known length before seeking, then seeks to a point short of the end', () => {
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			expect(video.currentTime).toBe(0);
			durationBecomes(Number.NaN);
			expect(video.currentTime).toBe(0);
			durationBecomes(1420);
			expect(video.currentTime).toBe(600);
		});

		it('waits for a known length, then forgets a point in the last 90 seconds', () => {
			savePosition('show-a', 6, 1400, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			expect(video.currentTime).toBe(0);
			durationBecomes(1420);
			expect(video.currentTime).toBe(0);
			expect(readPosition('show-a', 6, positions)).toBeNull();
		});

		describe('in a file that holds two episodes, at a place in the later one', () => {
			// 1 and 2 in one file, 2 beginning at 24:00; kept 30 s before
			// the file's end, in 2, while the length was not known.
			const served = { covers: 2, split: 1440 };
			const armJoined = (startedAtPoint: boolean) => {
				savePosition('show-j', 1, 2838, Number.NaN, positions, null, { last: 2, split: 1440 });
				return armSourceScopedListeners({
					video,
					showId: 'show-j',
					episode: 1,
					scope,
					positions,
					served,
					startedAtPoint
				});
			};
			/** What the start veil reads: the episode named (where the
			 *  stream stands), and the place its time is read in. */
			const veil = (start: ReturnType<typeof armJoined>) => {
				const named = playingSpot({
					episode: 1,
					served,
					point: start.heading() ?? video.currentTime,
					held: null
				}).episode;
				const resumes = start.resumesAt();
				const at =
					resumes === null ? null : playingSpot({ episode: 1, served, point: resumes, held: null });
				return { named, at };
			};

			for (const startedAtPoint of [false, true]) {
				const how = startedAtPoint ? 'an engine started at the point' : 'a stream from its src';
				it(`on its way, names 2 and resumes in 2; forgotten, names 1 and resumes nowhere (${how})`, () => {
					const start = armJoined(startedAtPoint);
					expect(veil(start)).toEqual({ named: 2, at: { episode: 2, seconds: 1398 } });
					metadataWith(2868);
					expect(video.currentTime).toBe(0);
					expect(veil(start)).toEqual({ named: 1, at: null });
				});
			}

			it('a point short of the end still resumes in 2 once sought to, named 2', () => {
				savePosition('show-j', 1, 1740, Number.NaN, positions, null, { last: 2, split: 1440 });
				const start = armSourceScopedListeners({
					video,
					showId: 'show-j',
					episode: 1,
					scope,
					positions,
					served
				});
				metadataWith(2868);
				expect(video.currentTime).toBe(1740);
				expect(veil(start)).toEqual({ named: 2, at: { episode: 2, seconds: 300 } });
			});
		});

		it('decides once: a later length change moves nothing', () => {
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(1420);
			video.currentTime = 700;
			durationBecomes(1425);
			expect(video.currentTime).toBe(700);
		});

		it('autoplay while waiting neither drops the resume nor writes over the kept point', () => {
			// The element autoplays: it starts playing, and ticks, before
			// the length is known. Neither is the viewer moving.
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			video.dispatchEvent(new Event('playing'));
			video.currentTime = 0.3;
			video.dispatchEvent(new Event('timeupdate'));
			video.dispatchEvent(new Event('pause'));
			expect(readPosition('show-a', 6, positions)).toBe(600);
			durationBecomes(1420);
			expect(video.currentTime).toBe(600);
		});

		it("the engine's own seek while waiting does not drop the resume", () => {
			// hls.js jumps gaps and the stream's start by seeking the
			// element; that is not the viewer moving.
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			video.currentTime = 0.2;
			video.dispatchEvent(new Event('seeking'));
			durationBecomes(1420);
			expect(video.currentTime).toBe(600);
		});

		it('leaving while waiting keeps the kept point', () => {
			// The element is still at zero while it waits; writing that
			// would forget where the episode was left.
			savePosition('show-a', 6, 600, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBe(600);
		});

		it('a length that never becomes known never seeks, and nothing is written for the stream', () => {
			savePosition('show-a', 6, 1400, Number.NaN, positions);
			arm('show-a', 6);
			metadataWith(Number.POSITIVE_INFINITY);
			video.dispatchEvent(new Event('playing'));
			video.currentTime = 40;
			video.dispatchEvent(new Event('timeupdate'));
			video.dispatchEvent(new Event('pause'));
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBe(1400);
		});

		it("a pending recovery's point is sought to wherever it falls", () => {
			// A recovery resumes the stream the viewer was watching a
			// moment ago; the cutoff is about what a later visit opens.
			recoveryResume.capture('show-a', 6, 1400);
			arm('show-a', 6);
			metadataWith(1420);
			expect(video.currentTime).toBe(1400);
		});
	});

	describe('an episode started but barely watched', () => {
		it('is marked started when its stream attaches, so a load that never opened still comes back to it', () => {
			arm('show-a', 6);
			expect(readPosition('show-a', 6, positions)).toBe(0);
		});

		it('attaching does not move a point already kept', () => {
			savePosition('show-a', 6, 600, 1420, positions);
			arm('show-a', 6);
			expect(readPosition('show-a', 6, positions)).toBe(600);
		});

		it('left in its first seconds, it stays started', () => {
			arm('show-a', 6);
			video.dispatchEvent(new Event('loadedmetadata'));
			playAt(5);
			scope.flush();
			expect(readPosition('show-a', 6, positions)).toBe(0);
		});

		it('a started mark opens from the start and is not judged finished, however short the stream', () => {
			savePosition('show-a', 6, 5, 60, positions);
			arm('show-a', 6);
			Object.defineProperty(video, 'duration', { configurable: true, get: () => 60 });
			video.currentTime = 0;
			video.dispatchEvent(new Event('loadedmetadata'));
			expect(video.currentTime).toBe(0);
			expect(readPosition('show-a', 6, positions)).toBe(0);
		});
	});

	it('a started mark does not wait for the length: the position is written as it plays', () => {
		// A mark at zero has nothing to judge, so a stream whose length is
		// not known keeps its position like any other.
		savePosition('show-a', 6, 0, Number.NaN, positions);
		arm('show-a', 6);
		Object.defineProperty(video, 'duration', {
			configurable: true,
			get: () => Number.POSITIVE_INFINITY
		});
		video.dispatchEvent(new Event('loadedmetadata'));
		video.currentTime = 600;
		video.dispatchEvent(new Event('pause'));
		expect(readPosition('show-a', 6, positions)).toBe(600);
	});
});

describe('armSourceScopedListeners — a session a Continue card opened', () => {
	it("writes the started mark and the played position for the card's row", () => {
		armSourceScopedListeners({
			video,
			showId: 'show-a',
			episode: 6,
			scope,
			positions,
			row: 'row-x'
		});
		video.dispatchEvent(new Event('loadedmetadata'));
		playAt(300);
		video.dispatchEvent(new Event('pause'));
		armSourceScopedListeners({
			video,
			showId: 'show-a',
			episode: 7,
			scope,
			positions,
			row: 'row-x'
		});

		clearRowPositions(['row-x'], positions);

		expect(readPosition('show-a', 6, positions)).toBeNull();
		expect(readPosition('show-a', 7, positions)).toBeNull();
	});
});

describe('a resume point holds the picture until the seek lands', () => {
	// The viewer must not see the stream's first frame, nor play it,
	// before the resume seek lands. The page shows its loading
	// treatment while the attach holds, and reveals at the point once
	// the seek landed there and playback started.
	let holds: boolean[];
	let play: ReturnType<typeof vi.fn>;
	let pause: ReturnType<typeof vi.fn>;
	let readyState: number;

	beforeEach(() => {
		holds = [];
		readyState = 1;
		Object.defineProperty(video, 'readyState', { configurable: true, get: () => readyState });
		play = vi.fn(() => {
			video.dispatchEvent(new Event('play'));
			video.dispatchEvent(new Event('playing'));
			return Promise.resolve();
		});
		pause = vi.fn();
		video.play = play as unknown as HTMLVideoElement['play'];
		video.pause = pause as unknown as HTMLVideoElement['pause'];
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	function armHolding(showId: string, episode: number, extra: Record<string, unknown> = {}) {
		// Built apart from the call, so the option the hold adds is not
		// an excess property of the input's literal.
		const input = {
			video,
			showId,
			episode,
			scope,
			positions,
			onResumeHold: (holding: boolean) => holds.push(holding),
			...extra
		};
		armSourceScopedListeners(input);
	}

	const holding = () => holds.at(-1) === true;

	function metadataWith(duration: number) {
		Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
		video.currentTime = 0;
		video.dispatchEvent(new Event('loadedmetadata'));
	}

	function seekedAt(seconds: number) {
		video.currentTime = seconds;
		video.dispatchEvent(new Event('seeked'));
	}

	const settle = () => new Promise<void>((r) => setTimeout(r, 0));

	it('holds from the attach, with autoplay off, when a kept point waits to be sought', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		video.autoplay = true;
		armHolding('show-a', 6);
		expect(holding()).toBe(true);
		expect(video.autoplay).toBe(false);
	});

	it('reveals at the point only once the seek landed there and playback started', async () => {
		savePosition('show-a', 6, 600, 1420, positions);
		video.autoplay = true;
		armHolding('show-a', 6);
		metadataWith(1420);
		expect(video.currentTime).toBe(600);
		expect(holding()).toBe(true);
		expect(play).not.toHaveBeenCalled();
		seekedAt(600);
		expect(play).toHaveBeenCalledTimes(1);
		await settle();
		expect(holding()).toBe(false);
		expect(video.autoplay).toBe(true);
		// Our own start is not held back.
		expect(pause).not.toHaveBeenCalled();
	});

	it('a seek landing short of the point does not reveal; one slightly off it does', async () => {
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		// The engine places the playhead at the stream's start before
		// the resume seeks; that is not the resume landing.
		seekedAt(0.2);
		metadataWith(1420);
		seekedAt(0.3);
		expect(play).not.toHaveBeenCalled();
		expect(holding()).toBe(true);
		// A seek snapped to a nearby keyframe has landed.
		seekedAt(599.2);
		expect(play).toHaveBeenCalledTimes(1);
		await settle();
		expect(holding()).toBe(false);
	});

	it('a seek landing before the stream buffered there reveals when frames play, not at the seek', async () => {
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		// HLS reports the seek done before the fragment at the point is
		// in: playback has not started yet.
		play.mockImplementation(() => new Promise<void>(() => {}));
		metadataWith(1420);
		seekedAt(600);
		await settle();
		expect(holding()).toBe(true);
		video.dispatchEvent(new Event('playing'));
		expect(holding()).toBe(false);
	});

	it('autoplay refused reveals paused at the point once its frame is in', async () => {
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		play.mockImplementation(() => Promise.reject(new DOMException('blocked', 'NotAllowedError')));
		metadataWith(1420);
		seekedAt(600);
		await settle();
		expect(holding()).toBe(true);
		readyState = 2;
		video.dispatchEvent(new Event('canplay'));
		expect(holding()).toBe(false);
		expect(video.currentTime).toBe(600);
	});

	it('autoplay refused with the frame already in reveals at once', async () => {
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		play.mockImplementation(() => Promise.reject(new DOMException('blocked', 'NotAllowedError')));
		metadataWith(1420);
		readyState = 4;
		seekedAt(600);
		await settle();
		expect(holding()).toBe(false);
	});

	it('playback started by anything else during the hold is held back: the resume wins', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		video.dispatchEvent(new Event('play'));
		expect(pause).toHaveBeenCalledTimes(1);
		metadataWith(1420);
		video.dispatchEvent(new Event('play'));
		expect(pause).toHaveBeenCalledTimes(2);
	});

	it('a length known late holds until it arrives, then reveals at the point', async () => {
		savePosition('show-a', 6, 600, Number.NaN, positions);
		armHolding('show-a', 6);
		metadataWith(Number.POSITIVE_INFINITY);
		expect(holding()).toBe(true);
		Object.defineProperty(video, 'duration', { configurable: true, get: () => 1420 });
		video.dispatchEvent(new Event('durationchange'));
		expect(video.currentTime).toBe(600);
		expect(holding()).toBe(true);
		seekedAt(600);
		await settle();
		expect(holding()).toBe(false);
	});

	it('a point in the last 90 seconds is forgotten, and revealed once the stream is back at its start', async () => {
		// The stream was started at the point, so it sits there when
		// the length judges the point finished: it is sought back to
		// its start, and revealed once that seek has landed.
		savePosition('show-a', 6, 1400, Number.NaN, positions);
		armHolding('show-a', 6, { startedAtPoint: true });
		Object.defineProperty(video, 'duration', { configurable: true, get: () => 1420 });
		video.currentTime = 1400;
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(readPosition('show-a', 6, positions)).toBeNull();
		expect(video.currentTime).toBe(0);
		expect(holding()).toBe(true);
		expect(play).not.toHaveBeenCalled();
		seekedAt(0);
		expect(play).toHaveBeenCalledTimes(1);
		await settle();
		expect(holding()).toBe(false);
	});

	it('a stream started at a point judged finished is sought to its start even while it reads zero', () => {
		// The metadata usually comes before the point's fragment is in, so
		// the element still reads zero. The engine has not let go of the
		// point: unless the element seeks, it moves the playhead there
		// once that fragment is buffered. The seek to zero is what tells
		// it to start from the beginning instead.
		savePosition('show-a', 6, 1400, Number.NaN, positions);
		armHolding('show-a', 6, { startedAtPoint: true });
		const seeks: number[] = [];
		video.addEventListener('seeking', () => seeks.push(video.currentTime));
		const set = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'currentTime');
		Object.defineProperty(video, 'currentTime', {
			configurable: true,
			get: () => set?.get?.call(video) as number,
			set: (s: number) => {
				set?.set?.call(video, s);
				video.dispatchEvent(new Event('seeking'));
			}
		});
		Object.defineProperty(video, 'duration', { configurable: true, get: () => 1420 });
		expect(video.currentTime).toBe(0);
		video.dispatchEvent(new Event('loadedmetadata'));
		expect(seeks).toEqual([0]);
		expect(holding()).toBe(true);
		expect(play).not.toHaveBeenCalled();
	});

	it('a point in the last 90 seconds, on a stream not started at it, reveals from its start at once', () => {
		// An mp4 stream opens at its start whatever the point: there is
		// nothing to seek back from, and nothing for the reveal to wait on.
		savePosition('show-a', 6, 1400, Number.NaN, positions);
		armHolding('show-a', 6);
		metadataWith(1420);
		expect(readPosition('show-a', 6, positions)).toBeNull();
		expect(holding()).toBe(false);
		expect(play).toHaveBeenCalledTimes(1);
		expect(video.currentTime).toBe(0);
	});

	it('a started mark, at zero, holds nothing', () => {
		savePosition('show-a', 6, 0, 1420, positions);
		video.autoplay = true;
		armHolding('show-a', 6);
		metadataWith(1420);
		expect(holds).not.toContain(true);
		expect(video.autoplay).toBe(true);
	});

	it('no point holds nothing', () => {
		video.autoplay = true;
		armHolding('show-a', 6);
		metadataWith(1420);
		expect(holds).not.toContain(true);
		expect(video.autoplay).toBe(true);
	});

	it("a pending recovery's point holds too, and reveals where it lands", async () => {
		recoveryResume.capture('show-a', 6, 432.5);
		armHolding('show-a', 6);
		expect(holding()).toBe(true);
		metadataWith(1420);
		expect(video.currentTime).toBe(432.5);
		seekedAt(432.5);
		await settle();
		expect(holding()).toBe(false);
	});

	it('the next attach ends the hold and gives autoplay back', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		video.autoplay = true;
		armHolding('show-a', 6);
		scope.flush();
		expect(holding()).toBe(false);
		expect(video.autoplay).toBe(true);
		// The retired hold holds nothing back any more.
		video.dispatchEvent(new Event('play'));
		expect(pause).not.toHaveBeenCalled();
	});

	it('a length that never arrives reveals after fifteen seconds, and the point outlives it', () => {
		// The bound only stops hiding the picture. Where the episode
		// was left is not given up: nothing the stream plays writes over
		// it, and a length that does arrive still seeks there.
		vi.useFakeTimers();
		savePosition('show-a', 6, 600, Number.NaN, positions);
		armHolding('show-a', 6);
		metadataWith(Number.POSITIVE_INFINITY);
		vi.advanceTimersByTime(14_999);
		expect(holding()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(holding()).toBe(false);
		expect(play).toHaveBeenCalledTimes(1);
		video.currentTime = 40;
		video.dispatchEvent(new Event('pause'));
		expect(readPosition('show-a', 6, positions)).toBe(600);
		Object.defineProperty(video, 'duration', { configurable: true, get: () => 1420 });
		video.dispatchEvent(new Event('durationchange'));
		expect(video.currentTime).toBe(600);
	});

	it('metadata that never arrives reveals after fifteen seconds, and leaving keeps the point', () => {
		vi.useFakeTimers();
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		vi.advanceTimersByTime(15_000);
		expect(holding()).toBe(false);
		scope.flush();
		expect(readPosition('show-a', 6, positions)).toBe(600);
	});

	it('the bound starts over when the seek is issued', () => {
		// Opening and landing are each waits on one fragment: the first
		// brings the metadata, the one at the point lands the seek.
		vi.useFakeTimers();
		savePosition('show-a', 6, 600, 1420, positions);
		armHolding('show-a', 6);
		vi.advanceTimersByTime(10_000);
		metadataWith(1420);
		vi.advanceTimersByTime(14_999);
		expect(holding()).toBe(true);
		vi.advanceTimersByTime(1);
		expect(holding()).toBe(false);
		expect(play).toHaveBeenCalledTimes(1);
	});
});

describe('the end of an episode', () => {
	function armed(onFinished: () => void) {
		armSourceScopedListeners({ video, showId: 'show-a', episode: 1, scope, positions, onFinished });
		playAt(0);
		video.dispatchEvent(new Event('loadedmetadata'));
	}

	it('is told once, as its last minutes are reached', () => {
		const onFinished = vi.fn();
		armed(onFinished);
		playAt(600);
		video.dispatchEvent(new Event('timeupdate'));
		expect(onFinished).not.toHaveBeenCalled();
		playAt(1400);
		video.dispatchEvent(new Event('timeupdate'));
		playAt(1410);
		video.dispatchEvent(new Event('timeupdate'));
		video.dispatchEvent(new Event('ended'));
		expect(onFinished).toHaveBeenCalledTimes(1);
	});

	it('is told when the stream ends before its last minutes were written', () => {
		const onFinished = vi.fn();
		armed(onFinished);
		video.dispatchEvent(new Event('ended'));
		expect(onFinished).toHaveBeenCalledTimes(1);
	});

	it('is not told for a stream whose length is not known, or one barely begun', () => {
		const onFinished = vi.fn();
		armed(onFinished);
		playAt(10, 60);
		video.dispatchEvent(new Event('pause'));
		playAt(900, Number.NaN);
		video.dispatchEvent(new Event('pause'));
		expect(onFinished).not.toHaveBeenCalled();
	});
});

describe('where the stream is on its way to', () => {
	// The point a stream opened at a resume point is on its way to, while
	// the element still reads zero or its start: the place a question asked
	// of playback now is answered from (the change-show picker, its switch).
	beforeEach(() => {
		video.play = vi.fn(() => Promise.resolve()) as unknown as HTMLVideoElement['play'];
		video.pause = vi.fn() as unknown as HTMLVideoElement['pause'];
	});

	function armed(extra: Record<string, unknown> = {}) {
		const input = { video, showId: 'show-a', episode: 6, scope, positions, ...extra };
		return armSourceScopedListeners(input);
	}

	function metadataWith(duration: number) {
		Object.defineProperty(video, 'duration', { configurable: true, get: () => duration });
		video.dispatchEvent(new Event('loadedmetadata'));
	}

	function seekedAt(seconds: number) {
		video.currentTime = seconds;
		video.dispatchEvent(new Event('seeked'));
	}

	it('is the kept point from the attach until its seek lands, then nothing', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		const start = armed();
		expect(start.heading()).toBe(600);
		// A seek before its own, landing elsewhere, leaves it on its way.
		seekedAt(300);
		expect(start.heading()).toBe(600);
		metadataWith(1420);
		expect(start.heading()).toBe(600);
		seekedAt(600);
		expect(start.heading()).toBeNull();
	});

	it('is nothing once its own seek lands, even off the point: the playhead is where it went', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		const start = armed();
		metadataWith(1420);
		seekedAt(603);
		expect(start.heading()).toBeNull();
	});

	it("is the point while the engine's own start lands near it, then its own seek's", () => {
		savePosition('show-a', 6, 600, 1420, positions);
		const start = armed({ startedAtPoint: true });
		seekedAt(599);
		expect(start.heading()).toBeNull();
		metadataWith(1420);
		expect(start.heading()).toBe(600);
		seekedAt(600);
		expect(start.heading()).toBeNull();
	});

	it("is a pending recovery's point until its seek lands", () => {
		savePosition('show-a', 6, 600, 1420, positions);
		recoveryResume.capture('show-a', 6, 42);
		const start = armed();
		expect(start.heading()).toBe(42);
		metadataWith(1420);
		seekedAt(42);
		expect(start.heading()).toBeNull();
	});

	it('is nothing with nowhere to seek to', () => {
		expect(armed().heading()).toBeNull();
	});

	it('is the start once the length forgets a point in its last 90 seconds, on a stream started at it', () => {
		savePosition('show-a', 6, 1400, Number.NaN, positions);
		const start = armed({ startedAtPoint: true });
		expect(start.heading()).toBe(1400);
		metadataWith(1420);
		expect(start.heading()).toBe(0);
		seekedAt(0);
		expect(start.heading()).toBeNull();
	});

	it('is nothing once a forgotten point leaves a stream not started at it where it opened', () => {
		savePosition('show-a', 6, 1400, Number.NaN, positions);
		const start = armed();
		metadataWith(1420);
		expect(start.heading()).toBeNull();
	});

	it('stays the point when the hold ends before the seek, as a handoff ends it', () => {
		savePosition('show-a', 6, 600, 1420, positions);
		const start = armed();
		start.endHold();
		expect(start.heading()).toBe(600);
	});

	it('is the point it waits to judge while the length is unknown', () => {
		savePosition('show-a', 6, 600, Number.NaN, positions);
		const start = armed();
		metadataWith(Number.NaN);
		expect(start.heading()).toBe(600);
	});
});
