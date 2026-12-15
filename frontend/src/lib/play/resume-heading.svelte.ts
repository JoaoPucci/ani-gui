/**
 * Where a stream attached at a resume point is on its way to: the point
 * its resume seek goes to, from the attach until that seek lands,
 * wherever it lands, or, before it is issued, until a seek lands within
 * reach of the point ($lib/play/resume-hold's `SEEK_LANDED_WITHIN_S`):
 * the engine starting there. Before its seek is issued the element reads
 * zero, or the stream's start, whatever the resume hold does. The attach
 * ($lib/play/arm-source-listeners) says where each seek of its own goes,
 * and when none is coming.
 */

import { SEEK_LANDED_WITHIN_S } from './resume-hold';

/** The part of a media element the heading watches. */
export interface Seekable {
	readonly currentTime: number;
	addEventListener(type: 'seeked', listener: () => void): void;
	removeEventListener(type: 'seeked', listener: () => void): void;
}

export interface ResumeHeading {
	/** A seek of the attach's own is on its way to `seconds`. */
	seeking(seconds: number): void;
	/** No seek is coming: the stream plays from where it is. */
	none(): void;
	/** Where the stream is on its way to; null once it got there, or
	 *  its own seek landed elsewhere, or with nowhere to go. */
	read(): number | null;
	/** Stops watching the element. */
	stop(): void;
}

/** Watch `video`, on its way to `startAt` (null: nowhere). */
export function resumeHeading(video: Seekable, startAt: number | null): ResumeHeading {
	// Read where playback stands: the player's names follow it
	// ($lib/play/playing-spot).
	let heading = $state(startAt);
	// Whether a seek of the attach's own is out: wherever it lands, the
	// stream is there. Before it, only a seek landing near the point —
	// the engine starting at it — is the way there.
	let own = false;
	const landed = () => {
		if (heading === null) return;
		if (own || Math.abs(video.currentTime - heading) <= SEEK_LANDED_WITHIN_S) heading = null;
	};
	video.addEventListener('seeked', landed);
	return {
		seeking: (seconds) => {
			heading = seconds;
			own = true;
		},
		none: () => void (heading = null),
		read: () => heading,
		stop: () => video.removeEventListener('seeked', landed)
	};
}
