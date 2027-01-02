// Acceptance: a download whose stream keeps its audio apart is one
// row in the dock from start to finish.
//
// Such a download is fetched in parts — the video, then the audio —
// and the parts are joined into one file before it is published. All
// of that is one download to the person who asked for it: the dock
// shows one row with one bar, which goes on reading as downloading
// through both parts and the join, and never goes back to starting
// between them. The lines below are the ones the backend sends for
// such a download, in its order: the resolve's, the tool's warnings,
// its speed once a second over both parts, the zero it reports as the
// tool ends, and nothing while the join runs.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import { downloadStore } from '../../src/lib/download/store.svelte';
import { startDownload } from '../../src/lib/download/start';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { m } from '../../src/lib/paraglide/messages';
import { formatSpeed } from '../../src/lib/download/speed';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';
import DownloadBar from '../../src/lib/components/DownloadBar.svelte';
import { API_BASE } from './setup';

import { wire } from '../answers';
import type { DownloadProgress, DownloadResponse } from '../../src/lib/api';

type Handler = (ev: MessageEvent) => void;
class FakeEventSource {
	static open: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, Handler[]> = {};
	constructor(url: string) {
		this.url = url;
		FakeEventSource.open.push(this);
	}
	addEventListener(name: string, h: Handler) {
		(this.listeners[name] ??= []).push(h);
	}
	close() {
		FakeEventSource.open = FakeEventSource.open.filter((e) => e !== this);
	}
	send(line: string) {
		for (const h of this.listeners.progress ?? [])
			h({ data: wire<DownloadProgress>({ line }) } as MessageEvent);
	}
	finish() {
		for (const h of this.listeners.done ?? [])
			h({ data: wire<DownloadResponse>({ dest_dir: '/dl' }) } as MessageEvent);
	}
}

const g = globalThis as unknown as { EventSource?: unknown };
let target: HTMLElement;
let apps: ReturnType<typeof mount>[] = [];

const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	g.EventSource = FakeEventSource;
	FakeEventSource.open = [];
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(async () => {
	for (const item of [...downloadStore.items]) downloadStore.cancel(item.id);
	await settle();
	for (const app of apps) unmount(app);
	apps = [];
	target.remove();
	delete g.EventSource;
});

const KIB = 1024;
/** The video part's speed, then the audio part's. */
const VIDEO_PART = [2400 * KIB, 2600 * KIB, 2500 * KIB];
const AUDIO_PART = [180 * KIB, 160 * KIB];

/** What the dock and the bottom bar show for the download. */
function shown(pop: HTMLElement, id: string) {
	const rows = pop.querySelectorAll<HTMLElement>('li.dl-row');
	return {
		rows: rows.length,
		status: rows[0]?.dataset.status,
		state: pop.querySelector(`[id="${id}-state"]`)?.textContent,
		bars: pop.querySelectorAll('.dl-row-bar').length,
		bottomBar: target.querySelectorAll('.dl-bar').length
	};
}

describe('a download fetched in parts and joined', () => {
	it('is one row, downloading throughout, until it is done', async () => {
		const id = startDownload({
			title: 'Dub Show',
			episode: '1',
			mode: 'dub',
			quality: 'best',
			destDir: '/dl'
		});
		await settle();
		apps.push(mount(DownloadDock, { target }));
		apps.push(mount(DownloadBar, { target }));
		flushSync();
		target.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')?.click();
		flushSync();
		const pop = document.getElementById('dl-dock-pop') as HTMLElement;
		const [stream] = FakeEventSource.open;
		expect(stream, 'the download is under way').toBeDefined();

		const downloading = {
			rows: 1,
			status: 'active',
			bars: 1,
			bottomBar: 1
		};
		const starting = m.download_dock_state_starting();
		const step = (line: string, state: string) => {
			stream.send(line);
			flushSync();
			const now = shown(pop, id);
			expect(now, line).toMatchObject({ ...downloading, state });
			expect(now.state, line).not.toBe(starting);
		};

		for (const line of [
			'Matched Dub Show',
			'WARNING: [generic] Falling back on generic information extractor'
		]) {
			step(line, m.download_dock_state_downloading());
		}
		for (const speed of [...VIDEO_PART, ...AUDIO_PART]) {
			step(
				`status.download.rate ${speed}`,
				m.download_dock_state_downloading_speed({ speed: formatSpeed(speed) })
			);
		}
		// The tool's last word as it ends; the join that follows sends
		// nothing, and the row stays as it was.
		step(
			'status.download.rate 0',
			m.download_dock_state_downloading_speed({ speed: formatSpeed(0) })
		);
		await settle();
		flushSync();
		expect(shown(pop, id).status, 'while the parts are joined').toBe('active');

		stream.finish();
		await settle();
		flushSync();
		expect(shown(pop, id)).toMatchObject({
			rows: 1,
			status: 'done',
			state: m.download_dock_state_done()
		});
	});
});
