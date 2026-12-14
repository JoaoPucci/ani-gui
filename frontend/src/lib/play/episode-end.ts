// When an episode counts as watched to its end, for the source
// listeners (`arm-source-listeners.ts`): its last minutes reached as a
// place is saved, or the stream ended. Told once per arming, whichever
// comes first.

import { isFinishedAt, RESUME_MIN_S } from './watch-position';

export interface EpisodeEnd {
	/** A place was saved at `time` of `duration`. */
	saved(time: number, duration: number): void;
	/** The stream ended. */
	ended(): void;
}

/** The end of one arming's episode, told to `onFinished` once. */
export function episodeEnd(onFinished?: () => void): EpisodeEnd {
	let told = false;
	const tell = () => {
		if (told) return;
		told = true;
		onFinished?.();
	};
	return {
		saved(time, duration) {
			if (time >= RESUME_MIN_S && isFinishedAt(time, duration)) tell();
		},
		ended: tell
	};
}
