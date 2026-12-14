import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { DubSlipKeeper, focusFollows } from './dub-slip-keeper';
import type { DubSlip } from './dub-caught';

type Shown = Exclude<DubSlip, 'hidden'>;
const SHOWN: Shown[] = ['caught', 'looking', 'found', 'not_found'];

describe('the audio note keeps its height', () => {
	it('of its tallest state while it is up', () => {
		const keeper = new DubSlipKeeper();
		expect(keeper.settle('caught', 64).floor).toBe(64);
		expect(keeper.settle('looking', 64).floor).toBe(64);
		expect(keeper.settle('not_found', 40).floor).toBe(64);
		expect(keeper.settle('not_found', 72).floor).toBe(72);
	});

	it('never below a height it was drawn at', () => {
		fc.assert(
			fc.property(
				fc.array(fc.tuple(fc.constantFrom(...SHOWN), fc.nat(400)), { minLength: 1 }),
				(renders) => {
					const keeper = new DubSlipKeeper();
					let tallest = 0;
					for (const [slip, tall] of renders) {
						tallest = Math.max(tallest, tall);
						expect(keeper.settle(slip, tall).floor).toBe(tallest);
					}
				}
			)
		);
	});
});

describe("the viewer's focus after Look for the dub", () => {
	it('moves to Hide once, when the answer to a press lands', () => {
		const keeper = new DubSlipKeeper();
		keeper.settle('caught', 60);
		expect(keeper.press('caught')).toBe(true);
		expect(keeper.settle('looking', 60).refocus).toBe(false);
		expect(keeper.settle('found', 50).refocus).toBe(true);
		expect(keeper.settle('found', 50).refocus).toBe(false);
	});

	it('moves on the subtitles playing in place of the dub too', () => {
		const keeper = new DubSlipKeeper();
		keeper.press('caught');
		keeper.settle('looking', 60);
		expect(keeper.settle('not_found', 50).refocus).toBe(true);
	});

	it('stays where it is with no press, and a look that came back caught keeps the press', () => {
		const keeper = new DubSlipKeeper();
		expect(keeper.settle('found', 50).refocus).toBe(false);
		expect(keeper.settle('not_found', 50).refocus).toBe(false);
		keeper.press('caught');
		expect(keeper.settle('caught', 60).refocus).toBe(false);
		expect(keeper.settle('found', 60).refocus).toBe(true);
	});

	it('takes no press while the note looks', () => {
		const keeper = new DubSlipKeeper();
		expect(keeper.press('looking')).toBe(false);
		expect(keeper.settle('found', 50).refocus).toBe(false);
	});

	it('goes to Hide only when it was lost or is still on the note', () => {
		const body = { tag: 'body' } as unknown as Element;
		const inside = { tag: 'button' } as unknown as Element;
		const elsewhere = { tag: 'input' } as unknown as Element;
		const slip = { contains: (node: Node | null) => node === (inside as unknown as Node) };
		expect(focusFollows(null, body, slip)).toBe(true);
		expect(focusFollows(body, body, slip)).toBe(true);
		expect(focusFollows(inside, body, slip)).toBe(true);
		expect(focusFollows(elsewhere, body, slip)).toBe(false);
	});
});
