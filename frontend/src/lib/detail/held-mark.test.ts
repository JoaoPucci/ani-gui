// The held mark on a show page's Play button, kept while the audio's
// row is out and worked out again once it is in.
import * as fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';

import { heldMark, type KeptMark } from './held-mark';

describe('heldMark', () => {
	it('keeps the mark while the row for the audio now asked is out', () => {
		// Held on the dub; the viewer picks the sub, whose row is out.
		const kept: KeptMark = { show: '42', held: true };
		// Nothing is worked out while the mark is kept: the page's
		// reactive reads happen only on the path that works it out.
		const heldNow = vi.fn(() => false);
		const mark = heldMark(kept, '42', false, heldNow);
		expect(mark).toEqual({ held: true, kept });
		expect(heldNow).not.toHaveBeenCalled();
	});

	it('works the mark out again once the row for that audio is in', () => {
		const kept: KeptMark = { show: '42', held: true };
		expect(heldMark(kept, '42', true, () => false)).toEqual({
			held: false,
			kept: { show: '42', held: false }
		});
	});

	it('carries no mark from the show before onto the next one', () => {
		// The page turns to show 43 while its row is out: what was kept
		// for 42 says nothing of it.
		const kept: KeptMark = { show: '42', held: true };
		expect(heldMark(kept, '43', false, () => false)).toEqual({
			held: false,
			kept: { show: '43', held: false }
		});
	});

	it('works the mark out, keeping nothing, before the page knows the show', () => {
		expect(heldMark({ show: '42', held: true }, null, false, () => true)).toEqual({
			held: true,
			kept: null
		});
	});

	it('is what was kept for the show while its row is out, and the mark worked out otherwise', () => {
		const show = fc.option(fc.constantFrom('42', '43'), { nil: null });
		fc.assert(
			fc.property(
				fc.option(fc.record({ show: fc.constantFrom('42', '43'), held: fc.boolean() }), {
					nil: null
				}),
				show,
				fc.boolean(),
				fc.boolean(),
				(kept, at, rowIn, now) => {
					const mark = heldMark(kept, at, rowIn, () => now);
					const keeps = !rowIn && at !== null && kept?.show === at;
					expect(mark.held).toBe(keeps ? kept!.held : now);
					expect(mark.kept).toEqual(at === null ? null : { show: at, held: mark.held });
				}
			)
		);
	});
});
