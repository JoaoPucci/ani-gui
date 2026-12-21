/**
 * The jump box while its episode is looked for ($lib/detail/jump-look). The
 * browser puts the viewer in a box it refuses and scrolls to it, which is
 * for a viewer who still waits there.
 */

const onScreen = (box: Element) => {
	const { top, bottom } = box.getBoundingClientRect();
	return top >= 0 && bottom <= window.innerHeight;
};

const formOf = (target: EventTarget | null) =>
	target instanceof Element ? target.closest('form') : null;

/** Watches, until `over`, whether the viewer goes on to something else: a
 *  press or a key outside the box's form. Returns what to ask once the look
 *  is done: whether to go by the box, by its limits as they are then. It
 *  says why not only to a viewer who still waits, with the box on screen. */
export function watchBox(box: HTMLInputElement, over: AbortSignal): () => boolean {
	const watching = new AbortController();
	const { signal } = watching;
	over.addEventListener('abort', () => watching.abort(), { signal });
	const form = box.closest('form');
	let gone = false;
	const elsewhere = (event: Event) => {
		// A key held down since the jump was sent is part of sending it.
		const held = event instanceof KeyboardEvent && event.repeat;
		if (!held && formOf(event.target) !== form) gone = true;
	};
	window.addEventListener('pointerdown', elsewhere, { capture: true, signal });
	window.addEventListener('keydown', elsewhere, { capture: true, signal });
	return () => {
		watching.abort();
		return gone || !onScreen(box) ? box.checkValidity() : box.reportValidity();
	};
}
