// Acceptance: a range download names the episode under way and its
// place in the range, in the download bar and in the downloads dock.
// Episodes 4 to 6 read "Ep 4 (1 of 3)", "Ep 5 (2 of 3)" and
// "Ep 6 (3 of 3)". They used to read "Ep 4 of 3", "Ep 5 of 3" and
// "Ep 6 of 3": the episode's own number set against the range's size.
//
// A range from episode 1 keeps the label it had: episodes 1 to 3 read
// "Ep 2 of 3", where the episode is its place.
//
// The place is counted from the range's start, so an episode the range
// passes over unannounced leaves the next one where it belongs. The dock row's
// text is also what a screen reader hears for the row's actions, which
// name it as their description.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import { downloadStore } from '../../src/lib/download/store.svelte';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';
import DownloadBar from '../../src/lib/components/DownloadBar.svelte';

let target: HTMLElement;
let dock: ReturnType<typeof mount> | null = null;
let bar: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
	dock = mount(DownloadDock, { target });
	bar = mount(DownloadBar, { target });
	flushSync();
});

afterEach(() => {
	if (dock) unmount(dock);
	dock = null;
	if (bar) unmount(bar);
	bar = null;
	target.remove();
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
});

function startRange(episode: string): string {
	const id = downloadStore.add({
		title: 'Frieren',
		episode,
		mode: 'sub',
		quality: '1080',
		destDir: '/dl'
	});
	downloadStore.markActive(id, new AbortController());
	flushSync();
	return id;
}

function openDock(): HTMLElement {
	target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
	flushSync();
	const pop = document.getElementById('dl-dock-pop');
	expect(pop, 'the popover opens').not.toBeNull();
	return pop as HTMLElement;
}

function shown(pop: HTMLElement): { bar: string | undefined; row: string | undefined } {
	return {
		bar: target.querySelector('.dl-bar .dl-bar-suffix')?.textContent?.trim(),
		row: pop.querySelector('li.dl-row .dl-row-ep')?.textContent?.trim()
	};
}

describe('a range download names its episode and its place in the range', () => {
	it('reads 1 of 3, 2 of 3 and 3 of 3 for episodes 4 to 6', () => {
		const id = startRange('4-6');
		const pop = openDock();
		for (const [line, label] of [
			['Playing episode 4', 'Ep 4 (1 of 3)'],
			['Playing episode 5', 'Ep 5 (2 of 3)'],
			['Playing episode 6', 'Ep 6 (3 of 3)']
		]) {
			downloadStore.setProgress(id, line);
			flushSync();
			expect(shown(pop), line).toEqual({ bar: label, row: label });
		}
	});

	it('keeps the next episode in its place after one the range passed over', () => {
		const id = startRange('4-6');
		const pop = openDock();
		downloadStore.setProgress(id, 'Playing episode 4');
		// The file before already holds 5, so it is never announced.
		downloadStore.setProgress(id, 'Playing episode 6');
		flushSync();
		expect(shown(pop)).toEqual({ bar: 'Ep 6 (3 of 3)', row: 'Ep 6 (3 of 3)' });
	});

	it('keeps "Ep 2 of 3" for a range from episode 1', () => {
		const id = startRange('1-3');
		const pop = openDock();
		downloadStore.setProgress(id, 'Playing episode 2');
		flushSync();
		expect(shown(pop)).toEqual({ bar: 'Ep 2 of 3', row: 'Ep 2 of 3' });
		expect(pop.querySelector('li.dl-row .dl-row-text')?.textContent).toContain('Ep 2 of 3');
	});

	it('names the label in what the row gives its actions to read', () => {
		const id = startRange('4-6');
		const pop = openDock();
		downloadStore.setProgress(id, 'Playing episode 5');
		flushSync();
		const text = pop.querySelector('li.dl-row .dl-row-text');
		expect(text?.textContent).toContain('Ep 5 (2 of 3)');
		const described = pop.querySelector(`[aria-describedby~="${text?.id}"]`);
		expect(described, 'an action names the row text as its description').not.toBeNull();
	});
});
