// Acceptance: a download of a show of one video names no episode in
// the downloads panel. Its row reads the title alone, with no "Ep 1"
// after it, and so does the strip of what is downloading. A download
// of an episode keeps its "Ep N".

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import { downloadStore } from '../../src/lib/download/store.svelte';
import { startDownload } from '../../src/lib/download/start';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';
import DownloadBar from '../../src/lib/components/DownloadBar.svelte';
import { API_BASE } from './setup';

import { wire } from '../answers';
import type { DownloadResponse } from '../../src/lib/api';
type Handler = (ev: MessageEvent) => void;
class FakeEventSource {
	static open: FakeEventSource[] = [];
	static opened = 0;
	url: string;
	listeners: Record<string, Handler[]> = {};
	constructor(url: string) {
		this.url = url;
		FakeEventSource.open.push(this);
		FakeEventSource.opened += 1;
	}
	addEventListener(name: string, h: Handler) {
		(this.listeners[name] ??= []).push(h);
	}
	close() {
		FakeEventSource.open = FakeEventSource.open.filter((e) => e !== this);
	}
	finish() {
		for (const h of this.listeners.done ?? [])
			h({ data: wire<DownloadResponse>({ dest_dir: '/dl' }) } as MessageEvent);
	}
}

const g = globalThis as unknown as { EventSource?: unknown };
let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;
let bar: ReturnType<typeof mount> | null = null;

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	g.EventSource = FakeEventSource;
	FakeEventSource.open = [];
	FakeEventSource.opened = 0;
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
	await settle();
	if (app) unmount(app);
	app = null;
	if (bar) unmount(bar);
	bar = null;
	target.remove();
	delete g.EventSource;
});

function start(single: boolean): string {
	return startDownload({
		title: 'A Film',
		episode: '1',
		mode: 'sub',
		quality: '1080',
		destDir: '/dl',
		single
	});
}

function openDock(): HTMLElement {
	app = mount(DownloadDock, { target });
	flushSync();
	target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
	flushSync();
	return document.getElementById('dl-dock-pop') as HTMLElement;
}

describe('a download of a show of one video in the downloads panel', () => {
	it('names the title alone, in the row and in the strip', async () => {
		start(true);
		await settle();
		const pop = openDock();
		const row = pop.querySelector<HTMLElement>('li.dl-row');
		expect(row, 'the row').not.toBeNull();
		expect(row!.querySelector('.dl-row-title')?.textContent).toBe('A Film');
		expect(row!.querySelector('.dl-row-ep')).toBeNull();
		expect(row!.querySelector('.dl-row-text')?.textContent).not.toContain(
			m.download_dock_ep_label_single({ episode: '1' })
		);

		bar = mount(DownloadBar, { target });
		flushSync();
		const strip = target.querySelector('.dl-bar');
		expect(strip?.textContent).toContain('A Film');
		expect(strip?.textContent).not.toContain(m.download_bar_ep_label_single({ episode: '1' }));
	});

	it('keeps "Ep N" for a download of an episode', async () => {
		start(false);
		await settle();
		const pop = openDock();
		expect(pop.querySelector('li.dl-row .dl-row-ep')?.textContent).toBe(
			m.download_dock_ep_label_single({ episode: '1' })
		);
		bar = mount(DownloadBar, { target });
		flushSync();
		expect(target.querySelector('.dl-bar')?.textContent).toContain(
			m.download_bar_ep_label_single({ episode: '1' })
		);
	});
});
