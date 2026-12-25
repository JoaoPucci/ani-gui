// The video the change-show picker names on Home and on the show page
// ($lib/history/link-unit): the card's episode, and the episodes after it
// one file holds, named as one as the player names the video playing.

import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { NO_UNIT, pickerUnit } from './link-unit';

describe("the picker's video off the player", () => {
	it('is the file of 1 and 2 when the card offers 1 and a file of 1 and 2 begins there', () => {
		expect(pickerUnit(1, 2)).toEqual({ range: '1–2', last: 2 });
		expect(pickerUnit(13, 14)).toEqual({ range: '13–14', last: 14 });
	});

	it('is none for an episode alone, or while the episode is not known', () => {
		expect(pickerUnit(2, null)).toEqual(NO_UNIT);
		expect(pickerUnit(2, 2)).toEqual(NO_UNIT);
		expect(pickerUnit(undefined, 2)).toEqual(NO_UNIT);
	});

	it('names a range exactly when the file goes past the episode, and measures against its last', () => {
		fc.assert(
			fc.property(
				fc.integer({ min: 1, max: 500 }),
				fc.option(fc.integer({ min: 0, max: 600 }), { nil: null }),
				(episode, last) => {
					const unit = pickerUnit(episode, last);
					if (last !== null && last > episode) {
						expect(unit).toEqual({ range: `${episode}–${last}`, last });
					} else {
						expect(unit).toEqual(NO_UNIT);
					}
				}
			)
		);
	});
});
