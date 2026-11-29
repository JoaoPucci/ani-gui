import { describe, expect, it, vi } from 'vitest';
import fc from 'fast-check';
import type { OnboardingTip } from '$lib/api';
import { beginArrival, chooseArrival, type ArrivalStore } from './arrival';

const tip = (id: string, over: Partial<OnboardingTip> = {}): OnboardingTip => ({
	id,
	kind: 'single',
	surface: 'show',
	moment: 'arrive',
	since: '0.19.0',
	places: [id],
	how_to: null,
	pending: true,
	...over
});

function store(over: Partial<ArrivalStore> = {}): ArrivalStore {
	return {
		tips: [],
		armed: null,
		armedAs: 'preview',
		disarm: vi.fn(),
		rearm: vi.fn(),
		markSeen: vi.fn(),
		...over
	};
}

const screen = {
	surface: 'show' as const,
	fullscreen: false,
	modalOpen: false,
	closedThisVisit: false,
	settled: () => true
};

describe('chooseArrival', () => {
	it('prefers a tip asked for over a pending one, as asked', () => {
		const asked = tip('b', { pending: false });
		const s = store({ tips: [tip('a')], armed: asked });
		expect(chooseArrival(s, screen)).toEqual({ tip: asked, asked: true });
	});

	it('is the pending tip whose place has settled when none is asked for', () => {
		const a = tip('a');
		expect(chooseArrival(store({ tips: [a] }), screen)).toEqual({ tip: a, asked: false });
	});

	it('a tip asked for shows after the visit’s tip closed; a pending one does not', () => {
		const now = { ...screen, closedThisVisit: true };
		expect(chooseArrival(store({ tips: [tip('a')] }), now)).toBeNull();
		const asked = tip('b');
		expect(chooseArrival(store({ armed: asked }), now)).toEqual({ tip: asked, asked: true });
	});

	it('none shows over a dialog or in fullscreen (property)', () => {
		fc.assert(
			fc.property(fc.boolean(), fc.boolean(), fc.boolean(), (fullscreen, modalOpen, armed) => {
				fc.pre(fullscreen || modalOpen);
				const s = store({ tips: [tip('a')], armed: armed ? tip('b') : null });
				return chooseArrival(s, { ...screen, fullscreen, modalOpen }) === null;
			})
		);
	});
});

describe('beginArrival', () => {
	it('a tip asked for is taken off the request, marks nothing seen, and closes the visit when seen', () => {
		const asked = tip('b');
		const s = store({ armed: asked });
		const visitClosed = vi.fn();
		const a = beginArrival(s, { tip: asked, asked: true }, visitClosed);
		expect(s.disarm).toHaveBeenCalledOnce();
		expect(a.shownAs).toBe('preview');
		a.markSeen('b');
		expect(s.markSeen).not.toHaveBeenCalled();
		a.closed(true);
		expect(visitClosed).toHaveBeenCalledOnce();
		expect(s.rearm).not.toHaveBeenCalled();
	});

	it('a tip asked for that gives way is asked for again, as it was, and the visit stays open', () => {
		const asked = tip('b');
		const s = store({ armed: asked });
		const visitClosed = vi.fn();
		const a = beginArrival(s, { tip: asked, asked: true }, visitClosed);
		a.closed(false);
		expect(s.rearm).toHaveBeenCalledWith(asked, 'preview');
		expect(visitClosed).not.toHaveBeenCalled();
	});

	it('a walkthrough that gives way is asked for again as a walkthrough', () => {
		const guide = tip('g', { kind: 'sequence', pending: false });
		// The store's disarm resets how a request shows, so the arrival
		// must read it first.
		const s: ArrivalStore = store({ armed: guide, armedAs: 'guide' });
		(s.disarm as ReturnType<typeof vi.fn>).mockImplementation(() => {
			(s as { armedAs: string }).armedAs = 'preview';
		});
		const a = beginArrival(s, { tip: guide, asked: true }, vi.fn());
		expect(a.shownAs).toBe('guide');
		a.closed(false);
		expect(s.rearm).toHaveBeenCalledWith(guide, 'guide');
	});

	it('a pending tip marks itself seen, and one that gives way stays pending', () => {
		const a = tip('a');
		const s = store({ tips: [a] });
		const visitClosed = vi.fn();
		const arrival = beginArrival(s, { tip: a, asked: false }, visitClosed);
		expect(s.disarm).not.toHaveBeenCalled();
		expect(arrival.shownAs).toBe('tip');
		arrival.markSeen('a');
		expect(s.markSeen).toHaveBeenCalledWith('a');
		arrival.closed(false);
		expect(s.rearm).not.toHaveBeenCalled();
		expect(visitClosed).not.toHaveBeenCalled();
		arrival.closed(true);
		expect(visitClosed).toHaveBeenCalledOnce();
	});
});
