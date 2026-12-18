import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { playerOpened, playerShows, showPlayer } from './player-shown';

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

describe('playerOpened', () => {
	const at = (href: string) => new URL(href, 'http://127.0.0.1:31337');
	const player = { url: at('/play/42?session=s-1'), error: null };

	it('is the player on the session, rendered for it', () => {
		const gone = showPlayer('s-1');
		expect(playerOpened(player, '/play/42', 's-1')).toBe(true);
		gone();
	});

	it('is not the player when no play page rendered for the session', () => {
		expect(playerOpened(player, '/play/42', 's-1')).toBe(false);
		const other = showPlayer('s-2');
		expect(playerOpened(player, '/play/42', 's-1')).toBe(false);
		other();
	});

	it('is not the error page, nor another page, whatever rendered', () => {
		const gone = showPlayer('s-1');
		expect(
			playerOpened({ ...player, error: { message: 'Internal Error' } }, '/play/42', 's-1')
		).toBe(false);
		expect(playerOpened({ url: at('/elsewhere'), error: null }, '/play/42', 's-1')).toBe(false);
		gone();
	});
});
