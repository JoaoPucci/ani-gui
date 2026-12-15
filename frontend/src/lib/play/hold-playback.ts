/**
 * Playback held while something asks the viewer a question over the
 * player — the change-show picker. The video is paused while it is
 * open, and anything that starts it meanwhile — its stream's autoplay,
 * the resume hold starting it once its seek landed — is held back too:
 * the picker takes the place it asks from as it opens, and a video that
 * played on under it would leave that place behind. On release it plays
 * again if it was playing when the hold began, or started while held; a
 * viewer who had paused comes back to a paused video.
 */

/** The part of a media element the hold uses. */
export interface Playable {
	readonly paused: boolean;
	pause(): void;
	play(): Promise<void> | void;
	addEventListener(type: 'play', listener: () => void): void;
	removeEventListener(type: 'play', listener: () => void): void;
}

/** Pause `media` (when there is one), hold it paused, and return what
 *  releases the hold. Released twice, it plays at most once. */
export function holdPlayback(media: Playable | null | undefined): (play?: boolean) => void {
	if (media === null || media === undefined) return () => {};
	let plays = !media.paused;
	if (plays) media.pause();
	const holdBack = () => {
		plays = true;
		media.pause();
	};
	media.addEventListener('play', holdBack);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		media.removeEventListener('play', holdBack);
		if (plays && media.paused) void Promise.resolve(media.play()).catch(() => {});
	};
}
