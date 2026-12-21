/** How long a page's download dialog waits on the page's check of the
 *  show's episodes. */
export class CheckWait {
	/** Whether the check is over, as the lookup says it
	 *  ($lib/detail/availability-lookup `setSettled`). */
	settled(over: boolean): void {
		void over;
	}

	/** The check's question left for the backend. */
	sent(): void {}

	/** Whether the wait on the check is over with the check still out. */
	get givenUp(): boolean {
		return false;
	}

	/** The page has gone. */
	end(): void {}
}
