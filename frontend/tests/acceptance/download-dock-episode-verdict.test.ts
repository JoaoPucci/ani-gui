// Acceptance: a download the provider fails (an episode the source
// does not carry, a video server that did not serve, an answer this
// version cannot read) tells the user so, in the dock, with the play
// page's own words.
//
// The backend ends the download stream with a typed provider
// failure, and the glue between the stream, the store and the dock
// once let the episode verdict (a unit variant, so no message rides
// with it) fall through to the generic "Download failed". Each case
// starts a real download through the real glue over a faked
// EventSource, fails it with its payload as the sidecar sends it,
// and reads the rendered dock row, so a dropped call anywhere
// between `startDownload`, the store and the dock's error marker
// cannot hide behind the mocked unit case.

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

describe('the download dock words a provider failure as the play page does', () => {
	it('an episode the source does not carry names the episode on its failed row', async () => {
		const id = startDownload({
			title: 'Frieren',
			episode: '7',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('/api/download/stream?')),
			'the download stream'
		);
		const stream = FakeEventSource.instances.find((i) => i.url.includes('/api/download/stream?'))!;
		// What the sidecar sends when the show is there and this
		// episode is not: the typed verdict with its key, no message.
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({ kind: 'episode_unavailable', key: 'error.play.episode_unavailable' })
		);
		await until(
			() => downloadStore.items.find((i) => i.id === id)?.status === 'error',
			'the row to fail'
		);

		const pop = openDock();
		// The marker is the span inside the failed row.
		const marker = pop.querySelector<HTMLElement>('span.dl-row-error');
		expect(marker, 'the failed row carries its error marker').not.toBeNull();
		expect(marker?.getAttribute('title')).toBe(m.play_play_failure_episode_unavailable());
		expect(marker?.getAttribute('title')).not.toBe(m.errors_failed_default());
		expect(pop.textContent).toContain('Frieren');
	});

	it("a stream server that did not serve names the source's video server on its failed row", async () => {
		// The chain's other verdict: the show was found and its stream
		// server did not serve the episode. The sidecar sends the stage
		// and host for its log; the row shows the one sentence every
		// surface shows, with neither, and not the connection copy.
		const id = startDownload({
			title: 'Frieren',
			episode: '8',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('/api/download/stream?')),
			'the download stream'
		);
		const stream = FakeEventSource.instances.find((i) => i.url.includes('/api/download/stream?'))!;
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({
				kind: 'stream_server_failed',
				key: 'error.play.stream_server_failed',
				stage: 'embed',
				host: 'video-host.example'
			})
		);
		await until(
			() => downloadStore.items.find((i) => i.id === id)?.status === 'error',
			'the row to fail'
		);

		const pop = openDock();
		const marker = pop.querySelector<HTMLElement>('span.dl-row-error');
		expect(marker, 'the failed row carries its error marker').not.toBeNull();
		expect(marker?.getAttribute('title')).toBe(m.backend_error_play_stream_server_failed());
		expect(marker?.getAttribute('title')).not.toContain('video-host.example');
		expect(marker?.getAttribute('title')).not.toBe(m.backend_error_network_unreachable());
	});

	it('a host whose name did not resolve is named on its failed row', async () => {
		// The download resolves through the same walk as play, and a
		// provider host that did not resolve on this machine gets the
		// play overlay's sentence: the host, and the DNS or VPN
		// settings to check, not the connection copy.
		const id = startDownload({
			title: 'Frieren',
			episode: '10',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('/api/download/stream?')),
			'the download stream'
		);
		const stream = FakeEventSource.instances.find((i) => i.url.includes('/api/download/stream?'))!;
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({
				kind: 'dns_failed',
				key: 'error.network.dns_failed',
				host: 'listing.invalid'
			})
		);
		await until(
			() => downloadStore.items.find((i) => i.id === id)?.status === 'error',
			'the row to fail'
		);

		const pop = openDock();
		const marker = pop.querySelector<HTMLElement>('span.dl-row-error');
		expect(marker, 'the failed row carries its error marker').not.toBeNull();
		expect(marker?.getAttribute('title')).toBe(
			m.backend_error_network_dns_failed({ host: 'listing.invalid' })
		);
		expect(marker?.getAttribute('title')).toContain('listing.invalid');
		expect(marker?.getAttribute('title')).not.toBe(m.backend_error_network_unreachable());
	});

	it('a source answer the resolver could not read says so on its failed row', async () => {
		// The download walks the same provider as play. A page this
		// version no longer reads gets the play overlay's sentence, not
		// the shared try-again-later one, and never the log detail.
		const id = startDownload({
			title: 'Frieren',
			episode: '9',
			mode: 'sub',
			quality: '1080',
			destDir: '/dl'
		});
		await until(
			() => FakeEventSource.instances.some((i) => i.url.includes('/api/download/stream?')),
			'the download stream'
		);
		const stream = FakeEventSource.instances.find((i) => i.url.includes('/api/download/stream?'))!;
		stream.dispatch(
			'error',
			wire<AniErrorPayload>({
				kind: 'parse_failed',
				key: 'error.scraper.parse_failed',
				detail: 'the page is not the search shape'
			})
		);
		await until(
			() => downloadStore.items.find((i) => i.id === id)?.status === 'error',
			'the row to fail'
		);

		const pop = openDock();
		const marker = pop.querySelector<HTMLElement>('span.dl-row-error');
		expect(marker, 'the failed row carries its error marker').not.toBeNull();
		expect(marker?.getAttribute('title')).not.toBe(m.backend_error_scraper_parse_failed());
		expect(marker?.getAttribute('title')).toBe(m.play_play_failure_unreadable());
		expect(marker?.getAttribute('title')).not.toContain('search shape');
	});
});
