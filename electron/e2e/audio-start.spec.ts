/**
 * A dub play starts on the dubbed audio, and a sub play on the
 * Japanese, whichever audio rendition the stream's host marks the
 * default — through the real hls.js in the packaged app's own Chromium.
 *
 * A host can file one dual-audio encode under an episode's sub and dub
 * pages and mark Japanese the default on both, and hls.js starts on the
 * rendition a master marks the default. The stream here has that
 * master: two audio renditions, Japanese (`DEFAULT=YES`) and English
 * (`DEFAULT=NO,AUTOSELECT=NO`), as megaplay.buzz serves for a dub
 * episode, over the video of the captions fixture. hls.js fetches the
 * playlist of the audio rendition it plays, and only that one, so the
 * stream server's log says which it started on.
 */
import type { ElectronApplication, Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from './launch';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';

const audioDir = path.join(__dirname, 'fixtures', 'dual-audio');
const videoDir = path.join(__dirname, 'fixtures', 'captions');

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

async function launch(): Promise<{ app: ElectronApplication; page: Page; profile: string }> {
	const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-audio-start-'));
	writeReplayConfig(tmp);
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: tmp }
	);
	const page = await appWindow(app);
	return { app, page, profile: tmp };
}

/** A server for the dual-audio stream, standing in for a host's CDN,
 *  that keeps the name of every file it was asked for. */
async function streamServer(): Promise<{ origin: string; asked: string[]; close: () => void }> {
	const types: Record<string, string> = {
		'.m3u8': 'application/vnd.apple.mpegurl',
		'.ts': 'video/mp2t'
	};
	const asked: string[] = [];
	const server = http.createServer((req, res) => {
		const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname);
		asked.push(name);
		const file = [audioDir, videoDir].map((d) => path.join(d, name)).find((f) => existsSync(f));
		if (!file) {
			res.writeHead(404).end();
			return;
		}
		const body = fs.readFileSync(file);
		res.writeHead(200, {
			'content-type': types[path.extname(name)] ?? 'application/octet-stream',
			'content-length': body.length
		});
		res.end(body);
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, asked, close: () => server.close() };
}

/** Play the stream in `mode` from the Continue card and return the
 *  audio playlists the player asked for once its picture is up. */
async function audioPlaylistsAskedIn(mode: 'sub' | 'dub'): Promise<string[]> {
	const stream = await streamServer();
	const { app, page, profile } = await launch();
	try {
		const play = await routeRealPlay(page, {
			profile,
			settings: { mode },
			stream: { upstreamUrl: `${stream.origin}/master.m3u8`, mediaKind: 'hls' }
		});
		await playFromContinue(page, play);
		await expect
			.poll(() => page.evaluate(() => document.querySelector('video')?.videoHeight ?? 0), {
				timeout: 30_000
			})
			.toBeGreaterThan(0);
		await expect
			.poll(() => stream.asked.filter((n) => n.startsWith('audio-')).length, { timeout: 10_000 })
			.toBeGreaterThan(0);
		return [...new Set(stream.asked.filter((n) => n.startsWith('audio-')))];
	} finally {
		await stopApp(app);
		stream.close();
	}
}

test('a dub play starts on the English audio a Japanese-default master also carries', async () => {
	test.setTimeout(120_000);
	expect(await audioPlaylistsAskedIn('dub')).toEqual(['audio-en.m3u8']);
});

test('a sub play starts on the Japanese audio', async () => {
	test.setTimeout(120_000);
	expect(await audioPlaylistsAskedIn('sub')).toEqual(['audio-ja.m3u8']);
});
