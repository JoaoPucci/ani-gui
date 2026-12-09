// @vitest-environment happy-dom
//
// Which of the top bar's changes the fold hears, and which may give its
// steps back.
import { describe, expect, it } from 'vitest';
import { heard } from './row-changes';

function bar() {
	const el = document.createElement('header');
	el.innerHTML =
		'<nav class="crumbs"><ol><li><span>A title</span></li></ol></nav>' +
		'<form class="topbar-search"><div class="topbar-dropdown"><p>a hit</p></div></form>' +
		'<div class="dl-dock"><span class="dl-speed">1 MB/s</span></div>';
	return el;
}
const record = (over: Partial<MutationRecord>) => over as MutationRecord;

describe('what the fold hears of the bar', () => {
	it('hears nothing of the search results drawn over the page', () => {
		const b = bar();
		expect(heard([record({ target: b.querySelector('.topbar-dropdown p')! })])).toEqual({
			row: false,
			trail: false
		});
	});

	it('hears an item beside the trail, as no change of the trail', () => {
		const b = bar();
		expect(heard([record({ target: b.querySelector('.dl-speed')!.firstChild! })])).toEqual({
			row: true,
			trail: false
		});
	});

	it("hears the trail's text, or the trail arriving or going, as the trail changing", () => {
		const b = bar();
		const crumbs = b.querySelector('.crumbs')!;
		expect(heard([record({ target: crumbs.querySelector('span')!.firstChild! })]).trail).toBe(true);
		expect(heard([record({ target: b, addedNodes: [crumbs] as unknown as NodeList })]).trail).toBe(
			true
		);
		expect(
			heard([record({ target: b, removedNodes: [crumbs] as unknown as NodeList })]).trail
		).toBe(true);
		const other = document.createElement('div');
		expect(
			heard([
				record({
					target: b,
					addedNodes: [other, document.createTextNode('x')] as unknown as NodeList
				})
			])
		).toEqual({ row: true, trail: false });
	});

	it('hears a batch as the trail changing where any of its changes in the row is', () => {
		const b = bar();
		expect(
			heard([
				record({ target: b.querySelector('.dl-speed')! }),
				record({ target: b.querySelector('.crumbs span')! })
			])
		).toEqual({ row: true, trail: true });
	});
});
