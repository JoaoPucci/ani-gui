/**
 * Where a stream attached at a resume point is on its way to: the point
 * its resume seek goes to, from the attach until a seek lands within
 * reach of it ($lib/play/resume-hold's `SEEK_LANDED_WITHIN_S`). The
 * element reads zero, or the stream's start, until then, whatever the
 * resume hold does. The attach ($lib/play/arm-source-listeners) says
 * where each seek of its own goes, and when none is coming.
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
	/** Where the stream is on its way to; null when it is there, or
	 *  nowhere. */
	read(): number | null;
	/** Stops watching the element. */
	stop(): void;
}

/** Watch `video`, on its way to `startAt` (null: nowhere). */
export function resumeHeading(video: Seekable, startAt: number | null): ResumeHeading {
	let heading = startAt;
	const landed = () => {
		if (heading !== null && Math.abs(video.currentTime - heading) <= SEEK_LANDED_WITHIN_S) {
			heading = null;
		}
	};
	video.addEventListener('seeked', landed);
	return {
		seeking: (seconds) => void (heading = seconds),
		none: () => void (heading = null),
		read: () => heading,
		stop: () => video.removeEventListener('seeked', landed)
	};
}
