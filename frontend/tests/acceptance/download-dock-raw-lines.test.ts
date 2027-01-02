// Acceptance: the dock speaks only the app's words.
//
// A download's tools write English whatever the locale, and the
// backend hands every line they write on as the download's progress.
// The dock translates the reports it knows; a line it does not know
// must not reach the user as it is, in the open dock's text or in any
// tooltip. These scenarios drive the store as the SSE consumer does.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import { downloadStore } from '../../src/lib/download/store.svelte';
import { m } from '../../src/lib/paraglide/messages';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	target.remove();
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
});

function openDock(): HTMLElement {
	app = mount(DownloadDock, { target });
	flushSync();
	const trigger = target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]');
	expect(trigger, 'the dock trigger renders when items exist').not.toBeNull();
	trigger?.click();
	flushSync();
	const pop = document.getElementById('dl-dock-pop');
	expect(pop, 'the popover opens').not.toBeNull();
	return pop as HTMLElement;
}

function running(line: string): void {
	const id = downloadStore.add({
		title: 'Frieren',
		episode: '7',
		mode: 'sub',
		quality: '1080',
		destDir: '/dl'
	});
	downloadStore.markActive(id, new AbortController());
	downloadStore.setProgress(id, line);
}

/** Every piece of text the open dock can show: its text and the
 *  tooltips of everything in it. */
function shown(pop: HTMLElement): string[] {
	const titles = [...pop.querySelectorAll('[title]')].map((el) => el.getAttribute('title') ?? '');
	return [pop.textContent ?? '', ...titles];
}

describe('the dock never shows a raw tool line', () => {
	it('a yt-dlp warning reaches neither the dock nor its tooltips', () => {
		running('WARNING: Your yt-dlp version (2025.09.26) is older than 90 days!');
		const pop = openDock();
		for (const text of shown(pop)) {
			expect(text).not.toContain('older than 90 days');
		}
		// No title of its own, so the bar shows the row's: the show's.
		expect(pop.querySelector('.dl-row-bar')?.hasAttribute('title')).toBe(false);
	});

	it('neither does a report name this build does not know', () => {
		running('status.download.brand_new_report');
		const pop = openDock();
		for (const text of shown(pop)) {
			expect(text).not.toContain('brand_new_report');
		}
	});

	it('a translated report still titles the progress bar', () => {
		running('status.download.retry_ffmpeg');
		const pop = openDock();
		const bar = pop.querySelector('.dl-row-bar');
		expect(bar?.getAttribute('title')).toBe(m.download_status_retry_ffmpeg());
	});
});
