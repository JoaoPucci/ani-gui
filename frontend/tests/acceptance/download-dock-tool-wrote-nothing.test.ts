// Acceptance: a download whose downloader exited cleanly having written
// no file, or an empty one, with no ffmpeg to fall back to or an ffmpeg
// that wrote nothing too. The backend fails it as a downloader that
// stopped with an error (`AniError::Scraper`, the
// `error.download.tool_failed` key: see
// backend/src/commands/download_test.rs,
// `a_tool_that_exits_cleanly_having_written_nothing_fails_the_download`),
// and the dock's failed row reads the download's own sentence for it,
// not the general one the same key reads elsewhere.
//
// Each case starts a real download through the real glue over a faked
// EventSource, fails it with the payload as the sidecar sends it, and
// reads the rendered dock row.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mount, unmount, flushSync } from 'svelte';

import { API_BASE } from './setup';
import { __resetApiBaseForTests } from '../../src/lib/api';
import { startDownload } from '../../src/lib/download/start';
import { downloadStore } from '../../src/lib/download/store.svelte';
import { m } from '../../src/lib/paraglide/messages';
import DownloadDock from '../../src/lib/components/DownloadDock.svelte';

import { wire } from '../answers';
import type { AniErrorPayload } from '../../src/lib/api';

type EsHandler = (ev: MessageEvent) => void;
class FakeEventSource {
	static instances: FakeEventSource[] = [];
	url: string;
	listeners: Record<string, EsHandler[]> = {};
	closed = false;
	constructor(url: string) {
		this.url = url;
		FakeEventSource.instances.push(this);
	}
	addEventListener(name: string, handler: EsHandler) {
		(this.listeners[name] ??= []).push(handler);
	}
	close() {
		this.closed = true;
	}
	dispatch(name: string, data?: string) {
		const ev = { data: data ?? '', type: name } as unknown as MessageEvent;
		for (const h of this.listeners[name] ?? []) h(ev);
	}
}
type GlobalLike = { EventSource?: typeof FakeEventSource };
const g = globalThis as unknown as GlobalLike;

let target: HTMLElement;
let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
	__resetApiBaseForTests(API_BASE);
	FakeEventSource.instances.length = 0;
	g.EventSource = FakeEventSource;
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
	target = document.createElement('div');
	document.body.appendChild(target);
});

afterEach(() => {
	if (app) unmount(app);
	app = null;
	delete g.EventSource;
	target.remove();
	for (const item of [...downloadStore.items]) downloadStore.dismiss(item.id);
});

async function until(predicate: () => boolean, what: string, timeoutMs = 8000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (predicate()) return;
		await new Promise((r) => setTimeout(r, 10));
	}
	throw new Error(`timed out waiting for ${what}\n--- DOM ---\n${target.textContent}`);
}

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

describe('the download dock, for a downloader that wrote nothing', () => {
	it.each([
		['one episode', '7'],
		['a range', '5-12']
	])('reads the download’s own downloader-stopped sentence, for %s', async (_, episode) => {
		const id = startDownload({
			title: 'Frieren',
			episode,
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('/api/download/stream?')),
			'the download stream'
		);
		const stream = FakeEventSource.instances.find((i) => i.url.includes('/api/download/stream?'))!;
		// What the sidecar sends when the downloader exited cleanly having
		// written nothing: the download-tool variant, its key, no message.
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'scraper', key: 'error.download.tool_failed' })
		);
		await until(
			() => downloadStore.items.find((i) => i.id === id)?.status === 'error',
			'the row to fail'
		);

		const pop = openDock();
		const marker = pop.querySelector<HTMLElement>('span.dl-row-error');
		expect(marker, 'the failed row carries its error marker').not.toBeNull();
		expect(marker?.getAttribute('title')).toBe(m.download_failure_tool());
		expect(marker?.getAttribute('title')).not.toBe(m.backend_error_download_tool_failed());
		expect(pop.textContent).toContain('Frieren');
	});
});
