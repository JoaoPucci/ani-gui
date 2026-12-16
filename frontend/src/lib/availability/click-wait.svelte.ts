/**
 * Which of a page's controls has a click waiting for an answer
 * ($lib/availability/steps-click), so the control can show it is busy.
 * The latest click is the one waiting: an earlier click whose wait ends
 * after it leaves it waiting.
 */

export class ClickWait<K extends string> {
	#waiting = $state<K | null>(null);
	#clicks = 0;

	/** Whether a click on `control` is waiting. */
	is(control: K): boolean {
		return this.#waiting === control;
	}

	/** A click on `control` starts waiting; the way to end its wait. */
	begin(control: K): () => void {
		const mine = ++this.#clicks;
		this.#waiting = control;
		return () => {
			if (this.#clicks === mine) this.#waiting = null;
		};
	}
}
