import { describe, expect, it } from 'vitest';
import { switchOpening } from './switch-opening';

describe('switchOpening', () => {
	it("opens the card's episode, or the pick's own further along", () => {
		expect(switchOpening({ episode: null }, 2)).toEqual({ place: 2, file: null, asked: 2 });
		expect(switchOpening({ episode: 7 }, 2)).toEqual({ place: 7, file: null, asked: 7 });
	});

	it('asks for the first episode of a file the place lies inside', () => {
		const file = { episode: 1, at: 1440 };
		expect(switchOpening({ episode: null, opens: file }, 2)).toEqual({
			place: 2,
			file,
			asked: 1
		});
		expect(switchOpening({ episode: 2, opens: file }, 1)).toEqual({ place: 2, file, asked: 1 });
	});
});
