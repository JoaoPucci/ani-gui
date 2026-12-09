// @vitest-environment happy-dom
//
// Reading the top bar's row off the page. happy-dom lays nothing out,
// so every box is given by hand.
import { afterEach, describe, expect, it } from 'vitest';
import { readRow } from './row-reading';

afterEach(() => {
	document.body.innerHTML = '';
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

type Rect = { left: number; right: number; top: number; bottom: number };
function place(el: Element, r: Rect) {
	const rect = { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top };
	el.getBoundingClientRect = () => ({ ...rect, toJSON: () => rect }) as DOMRect;
	el.getClientRects = () =>
		(rect.width > 0 || rect.height > 0 ? [rect] : []) as unknown as DOMRectList;
}
function widths(el: Element, scroll: number, client: number) {
	Object.defineProperty(el, 'scrollWidth', { configurable: true, value: scroll });
	Object.defineProperty(el, 'clientWidth', { configurable: true, value: client });
}

/** A one-row bar 800 wide from x=0, its content between 64 and 736:
 *  the trail from 60 to 300, the pill from 400 to 656, the window's
 *  buttons from 680 to 792. */
function oneRow() {
	const bar = makeBar();
	bar.style.columnGap = '24px';
	bar.style.paddingInlineStart = '64px';
	bar.style.paddingInlineEnd = '64px';
	place(bar, { left: 0, right: 800, top: 0, bottom: 82 });
	widths(bar, 800, 800);
	place(bar.querySelector('.topbar-measure')!, { left: 0, right: 800, top: 0, bottom: 0 });
	const crumbs = bar.querySelector<HTMLElement>('.crumbs')!;
	crumbs.style.paddingInlineEnd = '10px';
	place(crumbs, { left: 60, right: 300, top: 22, bottom: 60 });
	place(crumbs.querySelector('ol')!, { left: 90, right: 290, top: 30, bottom: 52 });
	const [home, title] = crumbs.querySelectorAll<HTMLElement>('li:not(.sep) > :is(a, span)');
	place(home, { left: 90, right: 130, top: 30, bottom: 52 });
	widths(home, 40, 40);
	place(title, { left: 150, right: 290, top: 30, bottom: 52 });
	widths(title, 260, 140);
	place(bar.querySelector('.topbar-search')!, { left: 400, right: 656, top: 16, bottom: 66 });
	place(bar.querySelector('.winctl')!, { left: 680, right: 792, top: 0, bottom: 82 });
	return { bar, crumbs, home, title };
}

describe('the fold action — reading the row', () => {
	it("gives the title what it shows and the row's room left beside the trail", () => {
		const { bar } = oneRow();
		// 140 shown; the pill starts 100 past the trail's end, less the
		// row's 24px gap.
		expect(readRow(bar)).toEqual({
			titleRoom: 140 + 76,
			titleWhole: 260,
			titleSlot: true,
			othersCut: false,
			overflow: false
		});
	});

	it('counts the room inside a trail that spans its own row', () => {
		const { bar, crumbs } = oneRow();
		// The trail's row: its box to the bar's content edge, its labels
		// ending 300 short of it (less its own padding).
		place(crumbs, { left: 60, right: 736, top: 82, bottom: 120 });
		crumbs.style.order = '10';
		place(bar.querySelector('.topbar-search')!, { left: 400, right: 656, top: 16, bottom: 66 });
		expect(readRow(bar).titleRoom).toBe(140 + (736 - 10 - 290));
	});

	it('reads a label that gives way but is not a title as owed no more than itself', () => {
		const { bar } = oneRow();
		bar.querySelector('li.yields')!.classList.remove('title-slot');
		expect(readRow(bar).titleSlot).toBe(false);
	});

	it('marks the row short when a label but the one that gives way is cut', () => {
		const { bar, home } = oneRow();
		widths(home, 44, 40);
		expect(readRow(bar).othersCut).toBe(true);
	});

	it('marks the row short when an item runs past the bar or wraps under the row', () => {
		const pushed = oneRow();
		place(pushed.bar.querySelector('.winctl')!, { left: 700, right: 812, top: 0, bottom: 82 });
		expect(readRow(pushed.bar).overflow).toBe(true);
		document.body.innerHTML = '';
		const wrapped = oneRow();
		place(wrapped.bar.querySelector('.winctl')!, { left: 64, right: 176, top: 90, bottom: 130 });
		expect(readRow(wrapped.bar).overflow).toBe(true);
	});

	it('reads a right-to-left row from its right: the room beside the trail is to its left', () => {
		// The same row mirrored in an 800-wide bar: the trail from 500 to
		// 740, the pill from 144 to 400, the buttons from 8 to 120.
		const { bar, crumbs, home, title } = oneRow();
		bar.style.direction = 'rtl';
		const mirror = (el: Element, r: Rect) =>
			place(el, { ...r, left: 800 - r.right, right: 800 - r.left });
		mirror(crumbs, { left: 60, right: 300, top: 22, bottom: 60 });
		mirror(crumbs.querySelector('ol')!, { left: 90, right: 290, top: 30, bottom: 52 });
		mirror(home, { left: 90, right: 130, top: 30, bottom: 52 });
		mirror(title, { left: 150, right: 290, top: 30, bottom: 52 });
		mirror(bar.querySelector('.topbar-search')!, { left: 400, right: 656, top: 16, bottom: 66 });
		mirror(bar.querySelector('.winctl')!, { left: 680, right: 792, top: 0, bottom: 82 });
		expect(readRow(bar)).toEqual({
			titleRoom: 140 + 76,
			titleWhole: 260,
			titleSlot: true,
			othersCut: false,
			overflow: false
		});
	});

	it('passes over a label that is not drawn', () => {
		const { bar, home } = oneRow();
		widths(home, 44, 40);
		place(home, { left: 0, right: 0, top: 0, bottom: 0 });
		expect(readRow(bar).othersCut).toBe(false);
	});

	it('owes a bar with no trail nothing', () => {
		const { bar } = oneRow();
		bar.querySelector('.crumbs')!.remove();
		expect(readRow(bar)).toMatchObject({ titleRoom: 0, titleWhole: 0, titleSlot: false });
	});
});
