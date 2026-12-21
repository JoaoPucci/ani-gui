/**
 * The jump box while its episode is looked for ($lib/detail/jump-look). The
 * browser puts the viewer in a box it refuses and scrolls to it, which is
 * theirs only while they still wait there.
 */

/** Holds the viewer's place in `box`, whose button goes off meanwhile.
 *  Returns what to ask once the look is over: whether to go by the box, by
 *  its limits as they are then. It says why not only to a viewer who is
 *  still in it, and one who came by the button is let out again. */
export function holdBox(box: HTMLInputElement): () => boolean {
	const came = document.activeElement === box;
	box.focus({ preventScroll: true });
	return () => {
		const waits = document.activeElement === box;
		if (!waits) return box.checkValidity();
		const goes = box.reportValidity();
		if (goes && !came) box.blur();
		return goes;
	};
}
