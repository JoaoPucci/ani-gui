/**
 * Playback held while something asks the viewer a question over the
 * player — the change-show picker — or a switch to the pick is on its
 * way. The video is paused while it is held, and anything that starts
 * it meanwhile — its stream's autoplay, the resume hold starting it once
 * its seek landed — is held back too: the picker and the switch take
 * the place they ask from as they begin, and a video that played on
 * under them would leave that place behind. Released to play, it plays
 * again if it was playing when the hold began, or something started it
 * while held; a viewer who had paused, with nothing starting it since,
 * comes back to a paused video. Released without, it plays nothing.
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
 *  releases the hold: to play, unless `play` is false. Released twice,
 *  it plays at most once. */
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
	return (play = true) => {
		if (released) return;
		released = true;
		media.removeEventListener('play', holdBack);
		if (play && plays && media.paused) void Promise.resolve(media.play()).catch(() => {});
	};
}
