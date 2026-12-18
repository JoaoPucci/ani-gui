import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { playerShows, showPlayer } from './player-shown';

describe('player-shown', () => {
	it('shows a session while a page says so, and not after', () => {
		const gone = showPlayer('s-1');
		expect(playerShows('s-1')).toBe(true);
		expect(playerShows('s-2')).toBe(false);
		gone();
		expect(playerShows('s-1')).toBe(false);
	});

	it('keeps showing a session while another page still shows it', () => {
		const first = showPlayer('s-1');
		const second = showPlayer('s-1');
		first();
		expect(playerShows('s-1')).toBe(true);
		second();
		expect(playerShows('s-1')).toBe(false);
	});

	it('counts a page that says it left twice once', () => {
		const first = showPlayer('s-1');
		const second = showPlayer('s-1');
		first();
		first();
		expect(playerShows('s-1')).toBe(true);
		second();
	});

	it('shows nothing for an empty session', () => {
		showPlayer('')();
		expect(playerShows('')).toBe(false);
	});

	it('shows exactly the sessions whose pages have not left', () => {
		const ids = fc.constantFrom('a', 'b', 'c');
		fc.assert(
			fc.property(fc.array(fc.tuple(ids, fc.boolean()), { maxLength: 12 }), (steps) => {
				const open: { id: string; leave: () => void }[] = [];
				for (const [id, leave] of steps) {
					if (leave && open.length > 0) open.shift()!.leave();
					else open.push({ id, leave: showPlayer(id) });
				}
				for (const id of ['a', 'b', 'c'])
					expect(playerShows(id)).toBe(open.some((o) => o.id === id));
				for (const o of open) o.leave();
			})
		);
	});
});
