// @vitest-environment happy-dom
//
// The adapter between the top bar and $lib/topbar/fold: when it
// settles the row and what it writes on the bar. happy-dom lays nothing
// out, so the reading is handed in, except where the action runs on the
// page's own.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { foldRow, type FoldDeps } from './fold-action';
import { FOLD_ORDER, type RowReading } from './fold';

/** Stand-in observers the test fires by hand. */
class FakeResize {
	static all: FakeResize[] = [];
	targets: Element[] = [];
	constructor(readonly fire: () => void) {
		FakeResize.all.push(this);
	}
	observe(el: Element) {
		this.targets.push(el);
	}
	disconnect() {
		this.targets = [];
	}
}
class FakeMutation {
	static all: FakeMutation[] = [];
	target: Node | null = null;
	options: MutationObserverInit | null = null;
	constructor(readonly fire: (records: MutationRecord[]) => void) {
		FakeMutation.all.push(this);
	}
	observe(target: Node, options: MutationObserverInit) {
		this.target = target;
		this.options = options;
	}
	disconnect() {
		this.target = null;
	}
}
/** A reading of a row whose label that gives way is a show's title,
 *  unless the case says otherwise. */
const fits = (over: Partial<RowReading> = {}): RowReading => ({
	titleRoom: 200,
	titleWhole: 200,
	titleSlot: true,
	othersCut: false,
	overflow: false,
	...over
});

function makeBar() {
	const bar = document.createElement('header');
	bar.className = 'topbar';
	bar.innerHTML =
		'<span class="topbar-measure" aria-hidden="true"></span>' +
		'<nav class="crumbs"><ol><li><a href="/">Home</a></li><li class="sep">·</li>' +
		'<li class="yields title-slot"><span>A title</span></li></ol></nav>' +
		'<form class="topbar-search"><input placeholder="Search anime…" />' +
		'<div class="topbar-dropdown"><p>a hit</p></div></form>' +
		'<div class="winctl"></div>';
	document.body.append(bar);
	return bar;
}

function harness(read: (bar: HTMLElement) => RowReading) {
	FakeResize.all = [];
	FakeMutation.all = [];
	const queue: (() => void)[] = [];
	const deps: FoldDeps = {
		Resize: FakeResize,
		Mutation: FakeMutation,
		later: (fn) => queue.push(fn),
		read: vi.fn(read),
		rem: () => 16
	};
	const flush = () => {
		while (queue.length) queue.shift()!();
	};
	return { deps, flush };
}

afterEach(() => {
	document.body.innerHTML = '';
});

describe('the fold action — when it settles', () => {
	it('settles once mounted, writing the steps it took and how many rows the bar has', () => {
		const bar = makeBar();
		const { deps } = harness(() => fits());
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.fold).toBe('');
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('takes the steps in order until the title has its room', () => {
		const bar = makeBar();
		// Short until the account is folded to its picture.
		const { deps } = harness((b) =>
			fits({ titleRoom: (b.dataset.fold ?? '').includes('chip') ? 120 : 60 })
		);
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.fold).toBe('gap hint chip');
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('moves the trail to a row of its own when nothing before it is enough', () => {
		const bar = makeBar();
		const { deps } = harness((b) =>
			fits({ titleRoom: (b.dataset.fold ?? '').includes('tworows') ? 600 : 40 })
		);
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.fold).toBe(FOLD_ORDER.join(' '));
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it('owes the title the minimum it is given, in rem', () => {
		const bar = makeBar();
		const { deps } = harness(() => fits({ titleRoom: 130, titleSlot: true }));
		// 8rem at 16px is 128: met. 9rem is 144: not, until the trail moves.
		const action = foldRow(bar, { minRem: 8 }, deps);
		expect(bar.dataset.fold).toBe('');
		action.update({ minRem: 9 });
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it("watches the bar's width through the sentinel that spans it, and nothing whose size the fold changes", () => {
		const bar = makeBar();
		const { deps } = harness(() => fits());
		const action = foldRow(bar, { minRem: 6 }, deps);
		const watched = FakeResize.all.flatMap((o) => o.targets);
		expect(watched).toEqual([bar.querySelector('.topbar-measure')]);
		action.destroy();
	});

	it('settles again when the bar changes width', () => {
		const bar = makeBar();
		let room = 200;
		const { deps } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.rows).toBe('1');
		room = 20;
		FakeResize.all[0].fire();
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it('settles again, before the next paint, when something in the bar changes', () => {
		const bar = makeBar();
		let room = 200;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		const mutations = FakeMutation.all[0];
		expect(mutations.target).toBe(bar);
		expect(mutations.options).toMatchObject({
			subtree: true,
			childList: true,
			characterData: true
		});
		room = 20;
		const title = bar.querySelector('.yields span')!;
		mutations.fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		// Queued, not run on the spot: one settle for a burst of changes.
		expect(bar.dataset.rows).toBe('1');
		mutations.fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		const reads = (deps.read as ReturnType<typeof vi.fn>).mock.calls.length;
		flush();
		expect(bar.dataset.rows).toBe('2');
		// One settle: every step tried once.
		expect((deps.read as ReturnType<typeof vi.fn>).mock.calls.length - reads).toBe(
			FOLD_ORDER.length + 1
		);
		action.destroy();
	});

	it('gives no step back for a change beside the trail alone, and gives them back once another page has its trail', () => {
		const bar = makeBar();
		let room = 20;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6, page: '/play/1' }, deps);
		expect(bar.dataset.rows).toBe('2');
		// A download's speed goes between two episodes: room comes back
		// beside the trail, for a moment.
		room = 200;
		const mutations = FakeMutation.all[0];
		mutations.fire([{ target: bar.querySelector('.winctl')! } as unknown as MutationRecord]);
		flush();
		expect(bar.dataset.fold).toBe(FOLD_ORDER.join(' '));
		// The next page, with its trail: the row has the room for good.
		action.update({ minRem: 6, page: '/anime/1' });
		flush();
		expect(bar.dataset.fold).toBe('');
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('gives no step back for the trail changing in place, as the player names its next episode', () => {
		const bar = makeBar();
		let room = 20;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6, page: '/play/1' }, deps);
		room = 200;
		const title = bar.querySelector('.yields span')!;
		FakeMutation.all[0].fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		flush();
		expect(bar.dataset.rows).toBe('2');
		// Parameters handed again unchanged settle nothing.
		action.update({ minRem: 6, page: '/play/1' });
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it('gives no step back for a trail drawn on the way to a page, and gives them back once the page has its own', () => {
		// On its way to a page the trail can change more than once: the
		// page names itself as it mounts, against what the layout knew of
		// the page before (where a search it came from is still named),
		// and the layout then resets it. The page is handed to the action
		// once that is done, in the same update the reset's trail is
		// written in: it settles after that update, not in it.
		const bar = makeBar();
		let room = 20;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6, page: '/anime/1' }, deps);
		expect(bar.dataset.rows).toBe('2');
		room = 200;
		const title = bar.querySelector('.yields span')!;
		const mutations = FakeMutation.all[0];
		mutations.fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		flush();
		expect(bar.dataset.rows).toBe('2');
		action.update({ minRem: 6, page: '/play/1' });
		expect(bar.dataset.rows).toBe('2');
		flush();
		expect(bar.dataset.rows).toBe('1');
		// Settled, the page's own trail changing gives nothing back.
		room = 20;
		FakeResize.all[0].fire();
		room = 200;
		mutations.fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		flush();
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it('gives steps back where the page arrives while a change in the row waits to settle', () => {
		const bar = makeBar();
		let room = 20;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6, page: '/anime/1' }, deps);
		expect(bar.dataset.rows).toBe('2');
		room = 200;
		const title = bar.querySelector('.yields span')!;
		FakeMutation.all[0].fire([{ target: title.firstChild! } as unknown as MutationRecord]);
		action.update({ minRem: 6, page: '/play/1' });
		flush();
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('takes no row of its own for a bar without a trail', () => {
		const bar = makeBar();
		bar.querySelector('.crumbs')!.remove();
		const { deps } = harness(() => fits({ overflow: true }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.fold).toBe(FOLD_ORDER.slice(0, -1).join(' '));
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('takes a step for a change beside the trail where the row runs short', () => {
		const bar = makeBar();
		let room = 200;
		const { deps, flush } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		room = 20;
		FakeMutation.all[0].fire([
			{ target: bar.querySelector('.winctl')! } as unknown as MutationRecord
		]);
		flush();
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it('gives steps back when the window widens', () => {
		const bar = makeBar();
		let room = 20;
		const { deps } = harness(() => fits({ titleRoom: room }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		room = 200;
		FakeResize.all[0].fire();
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});

	it('does not watch its own writes', () => {
		const bar = makeBar();
		const { deps } = harness(() => fits());
		const action = foldRow(bar, { minRem: 6 }, deps);
		const filter = FakeMutation.all[0].options?.attributeFilter ?? [];
		expect(filter).not.toContain('data-fold');
		expect(filter).not.toContain('data-rows');
		// A label's tooltip comes and goes with the fold: not a change
		// of width.
		expect(filter).not.toContain('title');
		action.destroy();
	});

	it("leaves a change inside the search's results alone: they are drawn over the page, not in the row", () => {
		const bar = makeBar();
		const { deps, flush } = harness(() => fits());
		const action = foldRow(bar, { minRem: 6 }, deps);
		const reads = (deps.read as ReturnType<typeof vi.fn>).mock.calls.length;
		const hit = bar.querySelector('.topbar-dropdown p')!;
		FakeMutation.all[0].fire([{ target: hit } as unknown as MutationRecord]);
		flush();
		expect((deps.read as ReturnType<typeof vi.fn>).mock.calls.length).toBe(reads);
		action.destroy();
	});

	it('lets go of everything it watches when the bar goes, and takes its words off the bar', () => {
		const bar = makeBar();
		const { deps, flush } = harness(() => fits({ titleRoom: 10 }));
		const action = foldRow(bar, { minRem: 6 }, deps);
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
		expect(FakeResize.all.every((o) => o.targets.length === 0)).toBe(true);
		expect(FakeMutation.all.every((o) => o.target === null)).toBe(true);
		expect(bar.dataset.fold).toBeUndefined();
		expect(bar.dataset.rows).toBeUndefined();
		// A settle queued before it went does nothing after.
		flush();
		expect(bar.dataset.fold).toBeUndefined();
	});

	it('still settles once on a page with no observers and no sentinel', () => {
		const bar = makeBar();
		bar.querySelector('.topbar-measure')!.remove();
		const action = foldRow(
			bar,
			{ minRem: 6 },
			{
				Resize: undefined,
				Mutation: undefined,
				later: (fn) => fn(),
				read: () => fits({ titleRoom: 200, titleSlot: true }),
				rem: () => 16
			}
		);
		expect(bar.dataset.rows).toBe('1');
		action.update({ minRem: 20 });
		// 20rem is 320px: 200 is short of it, so every step is taken.
		expect(bar.dataset.rows).toBe('2');
		action.destroy();
	});

	it("runs on the page's own observers, microtasks, reading and root size when given none", async () => {
		// happy-dom lays nothing out: the show's title shows nothing, so
		// every step is taken and the trail has a row of its own.
		const bar = makeBar();
		const action = foldRow(bar, { minRem: 6, page: '/anime/1' });
		expect(bar.dataset.fold).toBe(FOLD_ORDER.join(' '));
		expect(bar.dataset.rows).toBe('2');
		// Another page's trail is settled again in a microtask: a trail
		// whose label is no title owes no more than itself, here nothing.
		action.update({ minRem: 6, page: '/settings' });
		bar.querySelector('.crumbs li.yields')!.classList.remove('title-slot');
		await new Promise((r) => setTimeout(r, 0));
		expect(bar.dataset.fold).toBe('');
		expect(bar.dataset.rows).toBe('1');
		action.destroy();
	});
});
