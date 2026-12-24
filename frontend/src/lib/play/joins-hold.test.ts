// The joins the player's strip draws by, held over a question asked
// again for the same show.

import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { JoinsHold } from './joins-hold';

describe('JoinsHold', () => {
	it('draws the joins answered', () => {
		expect(new JoinsHold<string>().offeredFor('7', 'a', () => true)).toBe('a');
	});

	it("keeps the show's last answer while its question is asked again", () => {
		const hold = new JoinsHold<string>();
		hold.offeredFor('7', 'a', () => false);
		expect(hold.offeredFor('7', null, () => true)).toBe('a');
	});

	it('draws none once the question is not out: an answer that failed leaves the episode its own card', () => {
		const hold = new JoinsHold<string>();
		hold.offeredFor('7', 'a', () => false);
		expect(hold.offeredFor('7', null, () => false)).toBeNull();
	});

	it("never holds another show's joins, nor any before a show is known", () => {
		const hold = new JoinsHold<string>();
		hold.offeredFor('7', 'a', () => false);
		expect(hold.offeredFor('8', null, () => true)).toBeNull();
		const none = new JoinsHold<string>();
		none.offeredFor(null, 'a', () => false);
		expect(none.offeredFor(null, null, () => true)).toBeNull();
	});

	it('asks whether the question is out only when nothing is answered', () => {
		const asking = vi.fn(() => true);
		new JoinsHold<string>().offeredFor('7', 'a', asking);
		expect(asking).not.toHaveBeenCalled();
	});

	it("draws the answer, else the same show's last answer while asking, else none (property)", () => {
		const step = fc.record({
			show: fc.option(fc.constantFrom('7', '8'), { nil: null }),
			offered: fc.option(fc.constantFrom('a', 'b'), { nil: null }),
			asking: fc.boolean()
		});
		fc.assert(
			fc.property(fc.array(step, { maxLength: 12 }), (steps) => {
				const hold = new JoinsHold<string>();
				const seen: { show: string; offered: string }[] = [];
				for (const { show, offered, asking } of steps) {
					const last = seen.at(-1);
					const expected =
						offered ?? (asking && last !== undefined && last.show === show ? last.offered : null);
					expect(hold.offeredFor(show, offered, () => asking)).toBe(expected);
					if (offered !== null && show !== null) seen.push({ show, offered });
				}
			})
		);
	});
});
