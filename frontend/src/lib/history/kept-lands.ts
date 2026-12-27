/**
 * With the switch on, what the backend kept for Home's Continue rows,
 * held until a row's wait is given up ($lib/history/row-kept
 * `keptLands`): the row is then checked from it rather than drawn
 * without a number. With the switch off nothing is held, and a row
 * given up is given up.
 */

/** The rows' held lands; `giveUp` draws a row without a number. */
export function createKeptLands(giveUp: (row: string) => void) {
	// Never rendered from.
	const lands = new Map<string, () => boolean>();
	/** Whether `row` was checked from what was kept for it, held. */
	const land = (row: string): boolean => {
		const held = lands.get(row);
		lands.delete(row);
		try {
			return held?.() === true;
		} catch (thrown) {
			// A page step the land ran threw: the row is given up, and the
			// rows given up with it go on.
			console.error('home: a row could not be checked from what was kept:', thrown);
			return false;
		}
	};
	return {
		/** What was kept for `row` is held: `landing` checks the row from
		 *  it, and says whether it did. */
		hold: (row: string, landing: () => boolean): void => void lands.set(row, landing),
		land,
		/** `row`'s wait is given up: checked from what was kept, if anything
		 *  was, else drawn without a number. */
		giveUp: (row: string): void => {
			if (!land(row)) giveUp(row);
		}
	};
}
