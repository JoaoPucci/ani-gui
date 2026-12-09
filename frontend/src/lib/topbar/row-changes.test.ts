// @vitest-environment happy-dom
//
// Which of the top bar's changes the fold hears.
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
		expect(heard([record({ target: b.querySelector('.topbar-dropdown p')! })]).row).toBe(false);
	});

	it('hears an item beside the trail', () => {
		const b = bar();
		expect(heard([record({ target: b.querySelector('.dl-speed')!.firstChild! })]).row).toBe(true);
	});

	it("hears the trail's text, and the trail arriving or going", () => {
		const b = bar();
		const crumbs = b.querySelector('.crumbs')!;
		expect(heard([record({ target: crumbs.querySelector('span')!.firstChild! })]).row).toBe(true);
		expect(heard([record({ target: b, addedNodes: [crumbs] as unknown as NodeList })]).row).toBe(
			true
		);
		expect(heard([record({ target: b, removedNodes: [crumbs] as unknown as NodeList })]).row).toBe(
			true
		);
	});

	it('hears a batch where any of its changes is in the row', () => {
		const b = bar();
		const results = record({ target: b.querySelector('.topbar-dropdown p')! });
		expect(heard([results, record({ target: b.querySelector('.crumbs span')! })]).row).toBe(true);
		expect(heard([results, results]).row).toBe(false);
	});
});
