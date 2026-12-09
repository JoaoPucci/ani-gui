/**
 * An image's `load` or `error`, reported with what the image was drawn
 * for, and only while it is drawn.
 *
 * The browser goes on loading an image after the element leaves the
 * page: an answer that comes back after the app has moved on still
 * raises `load` or `error` on the element. Svelte does not remove a
 * handler written on an `<img>` (`onerror={…}`) when it takes the
 * element down: it removes one only from the window, the document, its
 * body and media elements. So such a handler ran after its frame was
 * gone, and read what it named at that moment: a `$derived` of a
 * component already destroyed, which Svelte answers with its last value
 * and a `derived_inert` warning, or the page's state as it stands by
 * then, which describes what the page shows next. A poster card
 * recorded its failure in the next page's visit that way, and the Home
 * hero measured the show it had left for the one it had moved on to.
 *
 * The action made here takes the value when the image is drawn (the
 * address that may fail, the show being measured) and again whenever
 * it is drawn for another, as Svelte hands an action its new argument.
 * While the image is held on screen by a transition that takes it out,
 * the argument is not updated, so the value stays the one the image
 * was drawn for. When the image is taken down, it stops listening:
 * nothing it raises later is reported. An empty value (no address,
 * no show) reports nothing, as the image then stands for nothing.
 *
 * An ESLint rule (eslint.config.js, which tests/lint/image-events.test.ts
 * exercises) keeps `onload` and `onerror` off every `<img>` under src/
 * outside src/lib/motion/, so each goes through here.
 */

/** What the action needs of an image element; an `HTMLImageElement`
 *  fits. */
export interface ReportingImage {
	addEventListener(type: string, fn: () => void): void;
	removeEventListener(type: string, fn: () => void): void;
}

/** The action `use:` takes: the element, and the value its event is
 *  about. */
export type ImageEventAction<I extends ReportingImage, T> = (
	img: I,
	value: T | null | undefined
) => { update(next: T | null | undefined): void; destroy(): void };

/**
 * A Svelte action that calls `report` with the value it was given and
 * the element, each time the element raises `type`, until the element
 * is taken down.
 */
export function imageEventAction<T, I extends ReportingImage = HTMLImageElement>(
	type: 'load' | 'error',
	report: (value: T, img: I) => void
): ImageEventAction<I, T> {
	return (img, value) => {
		let current = value;
		const raised = () => {
			if (current !== null && current !== undefined && current !== '') report(current, img);
		};
		img.addEventListener(type, raised);
		return {
			update(next) {
				current = next;
			},
			destroy() {
				img.removeEventListener(type, raised);
			}
		};
	};
}
