// What the player's slip shows, and the rows hidden until restart.

import { beforeEach, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import {
	__resetHiddenRowsForTests,
	hideRow,
	isRowHidden,
	notePick,
	noteSwitch,
	pickedRow,
	slipState,
	takeSwitch,
	type SlipInputs
} from './guess-slip';

beforeEach(() => __resetHiddenRowsForTests());

const inputs = fc.record({
	row: fc.option(fc.constantFrom('listing:a-1', 'b-2'), { nil: null }),
	aside: fc.boolean(),
	linked: fc.boolean(),
	switched: fc.boolean(),
	settled: fc.boolean(),
	offered: fc.boolean(),
	asking: fc.boolean(),
	quiet: fc.constantFrom(undefined, 'holding' as const, 'asks' as const, 'settled' as const)
});

describe('slipState', () => {
	it('shows nothing for a session no guess opened, or once hidden', () => {
		fc.assert(
			fc.property(inputs, (s: SlipInputs) => {
				if (s.row === null || s.aside) expect(slipState(s)).toBe('none');
			})
		);
	});

	it('notes a link elsewhere before anything else it could show', () => {
		fc.assert(
			fc.property(inputs, (s: SlipInputs) => {
				if (s.row !== null && !s.aside && s.linked) expect(slipState(s)).toBe('linked');
			})
		);
	});

	it('holds its room until the offer is decided, then asks while the offer still asks', () => {
		const base = { row: 'listing:a-1', aside: false, linked: false, switched: false };
		expect(slipState({ ...base, settled: false, offered: false, asking: false })).toBe('holding');
		expect(slipState({ ...base, settled: false, offered: true, asking: true })).toBe('holding');
		expect(slipState({ ...base, settled: true, offered: true, asking: true })).toBe('guess');
		expect(slipState({ ...base, settled: true, offered: false, asking: false })).toBe('none');
		// An offer kept only to change the show again asks nothing.
		expect(slipState({ ...base, settled: true, offered: true, asking: false })).toBe('none');
	});

	it('holds no room for a session no guess opened, which can only change a named show again', () => {
		const base = { row: 'listing:a-1', aside: false, linked: false, switched: false };
		expect(slipState({ ...base, settled: false, offered: false, asking: false, asks: false })).toBe(
			'none'
		);
		expect(slipState({ ...base, settled: true, offered: true, asking: false, asks: false })).toBe(
			'none'
		);
		// A pick kept watching past still says so.
		expect(
			slipState({ ...base, linked: true, settled: true, offered: true, asking: false, asks: false })
		).toBe('linked');
	});

	it('says once that the show was switched, before the question or the held room', () => {
		fc.assert(
			fc.property(inputs, (s: SlipInputs) => {
				if (s.row !== null && !s.aside && !s.linked && s.switched)
					expect(slipState(s)).toBe('switched');
			})
		);
	});

	it('asks the question only for an offer that asks', () => {
		fc.assert(
			fc.property(inputs, (s: SlipInputs) => {
				if (slipState(s) === 'guess') expect(s.offered && s.asking && s.settled).toBe(true);
			})
		);
	});

	it("holds its room while a guessed play's quiet settle reads, though the offer is decided", () => {
		const base = { row: 'listing:a-1', aside: false, linked: false, switched: false };
		const asks = { ...base, settled: true, offered: true, asking: true };
		expect(slipState({ ...asks, quiet: 'holding' })).toBe('holding');
		// Once the settle asks, or with none (the switch off), the slip is
		// the released one.
		expect(slipState({ ...asks, quiet: 'asks' })).toBe('guess');
		expect(slipState(asks)).toBe('guess');
		expect(
			slipState({ ...base, settled: false, offered: false, asking: false, quiet: 'asks' })
		).toBe('holding');
	});

	it('withdraws the question once the guess settled, late or not', () => {
		const base = { row: 'listing:a-1', aside: false, linked: false, switched: false };
		expect(
			slipState({ ...base, settled: true, offered: true, asking: true, quiet: 'settled' })
		).toBe('none');
		expect(
			slipState({ ...base, settled: false, offered: false, asking: false, quiet: 'settled' })
		).toBe('none');
	});

	it('asks nothing while the settle reads or once it settled, and is the released slip otherwise', () => {
		fc.assert(
			fc.property(inputs, (s: SlipInputs) => {
				const state = slipState(s);
				if (s.quiet === 'holding' || s.quiet === 'settled') expect(state).not.toBe('guess');
				if (s.quiet === undefined || s.quiet === 'asks')
					expect(state).toBe(slipState({ ...s, quiet: undefined }));
				// What the viewer did on the slip is said whatever the settle.
				if (s.row !== null && !s.aside && s.linked) expect(state).toBe('linked');
			})
		);
	});
});

describe('rows picked on the player', () => {
	it('are remembered until the app restarts', () => {
		expect(pickedRow('listing:a-1')).toBe(false);
		notePick('listing:a-1');
		expect(pickedRow('listing:a-1')).toBe(true);
		expect(pickedRow('b-2')).toBe(false);
		expect(pickedRow(null)).toBe(false);
		__resetHiddenRowsForTests();
		expect(pickedRow('listing:a-1')).toBe(false);
	});
});

describe('a switch to the picked show', () => {
	it('is told once, to the session of its row', () => {
		noteSwitch('listing:a-1', 'JoJo 2000');
		expect(takeSwitch('b-2')).toBeNull();
		expect(takeSwitch('listing:a-1')).toBeNull();
		noteSwitch('listing:a-1', 'JoJo 2000');
		expect(takeSwitch('listing:a-1')).toBe('JoJo 2000');
		expect(takeSwitch('listing:a-1')).toBeNull();
		expect(takeSwitch(null)).toBeNull();
	});
});

describe('hidden rows', () => {
	it('are hidden until the app restarts, each row on its own', () => {
		expect(isRowHidden('listing:a-1')).toBe(false);
		hideRow('listing:a-1');
		expect(isRowHidden('listing:a-1')).toBe(true);
		expect(isRowHidden('b-2')).toBe(false);
		expect(isRowHidden(null)).toBe(false);
		__resetHiddenRowsForTests();
		expect(isRowHidden('listing:a-1')).toBe(false);
	});
});
