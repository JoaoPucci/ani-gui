import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { franchisePreview } from './franchise-preview';
import type { LinkWire, ShowView, StripWire, WatchOrder, WatchOrderStack } from '$lib/api';
import type { ShowAnswer } from './session-memo';

const summary = { total: 8, main: 5, films: 1, sides: 1, recaps: 1, posters: [] };
const stack = (name: string): WatchOrderStack => ({ front: '10', name, summary });

/** A show page's answer: a strip, a lone link, or neither. */
function shown(
	order: WatchOrder,
	place: 'strip' | 'link' | 'none',
	name: string,
	complete = true
): ShowAnswer {
	const strip =
		place === 'strip' ? ({ complete, stack: stack(name) } as unknown as StripWire) : null;
	const link =
		place === 'link' ? ({ complete, stack: stack(name), similar_hidden: [] } as LinkWire) : null;
	return { view: { order, strip, link, history: true } as ShowView };
}

describe("the franchise placeholder's words", () => {
	it("are the name the show page's stack gives and the order it was read in", () => {
		expect(franchisePreview(shown('linked', 'link', 'Saga'))).toEqual({
			name: 'Saga',
			order: 'linked'
		});
		expect(franchisePreview(shown('released', 'strip', 'Fate/stay night'))).toEqual({
			name: 'Fate/stay night',
			order: 'released'
		});
	});

	it('are none before any show page of the franchise has answered', () => {
		expect(franchisePreview(null)).toBeNull();
	});

	it('are none when the show page could not read its franchise', () => {
		expect(franchisePreview({ view: null })).toBeNull();
	});

	it('are none when the show page drew no franchise link', () => {
		expect(franchisePreview(shown('linked', 'none', 'Saga'))).toBeNull();
	});

	it('are none for a franchise read in part, whose button the show page cannot know', () => {
		expect(franchisePreview(shown('linked', 'link', 'Saga', false))).toBeNull();
		expect(franchisePreview(shown('linked', 'strip', 'Saga', false))).toBeNull();
	});

	it('are none when the stack carries no name', () => {
		expect(franchisePreview(shown('linked', 'link', ''))).toBeNull();
	});

	it('are, for any answer, either none or exactly the stack the page links from', () => {
		fc.assert(
			fc.property(
				fc.constantFrom<WatchOrder>('linked', 'released'),
				fc.constantFrom<'strip' | 'link' | 'none'>('strip', 'link', 'none'),
				fc.string(),
				fc.boolean(),
				(order, place, name, complete) => {
					const preview = franchisePreview(shown(order, place, name, complete));
					const named = place !== 'none' && complete && name !== '';
					expect(preview).toEqual(named ? { name, order } : null);
				}
			)
		);
	});
});
