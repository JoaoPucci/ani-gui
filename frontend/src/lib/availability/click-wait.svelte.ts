/**
 * Which of a page's controls has a click waiting for an answer.
 */

export class ClickWait<K extends string> {
	/** Whether a click on `control` is waiting. */
	is(control: K): boolean {
		void control;
		return false;
	}

	/** A click on `control` starts waiting; the way to end its wait. */
	begin(control: K): () => void {
		void control;
		return () => {};
	}
}
