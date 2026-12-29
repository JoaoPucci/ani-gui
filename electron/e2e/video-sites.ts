/**
 * Stand-ins for the video sources' sites, served on this machine, so a
 * play with the video sources switched on can succeed in the packaged
 * app end to end.
 *
 * The e2e package's backend is a test-run build: in a test run it asks
 * megaplay, zokoanime and hianime at the loopback origins
 * `ANI_GUI_TEST_VIDEO_SITES` names in place of their real sites
 * (backend/src/sources/registry/stand_in.rs), and a launch names them
 * through launchPackagedApp's `videoSites` alone. A release is built
 * without the feature and asks no stand-in (video-sites-release.spec.ts,
 * and the release-shaped jobs' search of its backend).
 *
 * Each site is a server of its own, answering as the real one does:
 *
 * - megaplay, at `/stream/mal/<MAL id>/<episode>/<sub|dub>`, its player
 *   page (tests/fixtures/direct/megaplay-player.html, the media id in
 *   its player element made the episode's own) for an episode the spec
 *   lists, and its error card for any other; and at
 *   `/stream/getSourcesNew?id=<media id>`, the sources answer naming the
 *   episode's master on the media host below;
 * - zokoanime, at the same address, a player page carrying the
 *   episode's master in its payload as the host writes it, or its
 *   not-found card (tests/fixtures/direct/zokoanime-not-found.html);
 * - hianime, whatever the spec says, and by default a 503 for every
 *   request: the site is down; or cut off, every connection dropped
 *   before an answer (HIANIME_UNREACHABLE).
 *
 * megaplay and zokoanime can also hold their answers: a request
 * `holding` names for its site is recorded as it comes and answered
 * only once `release` is called, so a spec can keep a card's check in
 * its turn at a site's pace while it does something else.
 *
 * The media host serves the e2e suite's HLS fixtures by name: `video`
 * is fixtures/captions (two renditions of 24 s of video), and
 * `dual-audio` is fixtures/dual-audio's master over that video, with
 * Japanese marked the default. Every request any of the four is asked
 * is recorded, with when it came, so a spec reads which site was asked
 * for what. Nothing here reaches beyond this machine.
 */
import fs from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import path from 'node:path';

const repoFixtures = path.join(__dirname, '..', '..', 'tests', 'fixtures');
const e2eFixtures = path.join(__dirname, 'fixtures');

/** The streams the media host serves, each from the directories its
 *  files are read from, first match first. */
const STREAMS: Record<StreamName, string[]> = {
	video: [path.join(e2eFixtures, 'captions')],
	'dual-audio': [path.join(e2eFixtures, 'dual-audio'), path.join(e2eFixtures, 'captions')]
};

export type StreamName = 'video' | 'dual-audio';

/** The sites the stand-ins stand in for, by the label each source has. */
export type Site = 'megaplay' | 'zokoanime' | 'hianime';

/** One request a stand-in was asked. */
export interface Asked {
	host: Site | 'media';
	method: string;
	/** The path and query asked for. */
	url: string;
	/** When it came, in milliseconds since the epoch. */
	at: number;
}

/** An episode a site has: its MyAnimeList entry, its number, its audio,
 *  and the stream it plays. */
export interface Listed {
	mal: number;
	episode: number;
	mode: 'sub' | 'dub';
	stream: StreamName;
}

export interface VideoSites {
	/** The launch's `videoSites`: every site's origin, as the backend
	 *  reads them. */
	named: string;
	/** Every request any stand-in was asked, in the order they came. */
	asked: Asked[];
	/** The requests `host` was asked. */
	askedOf(host: Asked['host']): Asked[];
	/** Lists `listed` on `site` from now on. */
	list(site: 'megaplay' | 'zokoanime', listed: Listed): void;
	/** Answers every request held so far, and holds none from now on.
	 *  A request whose asker has gone is not answered. */
	release(): void;
	close(): void;
}

/** How hianime's stand-in answers a request: a status and a body. */
export type HianimeAnswer = (url: URL) => { status: number; body?: string };

/** hianime down: every request answered 503. The stand-in's default. */
export const HIANIME_DOWN: HianimeAnswer = () => ({ status: 503 });

/** hianime unreachable: every connection cut as soon as it opens,
 *  before any answer, as a site that is gone from the network fails.
 *  The backend takes a source down at once on such a failure
 *  (backend/src/sources/health.rs), where a 503 takes three in a row.
 *  Each connection is recorded, as `CONNECT`, with no path. */
export const HIANIME_UNREACHABLE = 'unreachable' as const;

/** hianime up and carrying nothing: its search answers the notice the
 *  site renders an empty search with, "No animes found.", which the
 *  backend reads as the site's absence
 *  (backend/src/scraper/hianime/parse.rs), and anything else 404. */
export const HIANIME_HAS_NOTHING: HianimeAnswer = (url) =>
	url.pathname === '/search'
		? { status: 200, body: '<html><body><p>No animes found.</p></body></html>' }
		: { status: 404 };

function fixture(...parts: string[]): string {
	return fs.readFileSync(path.join(repoFixtures, ...parts), 'utf8');
}

/** A zokoanime player page carrying `src` in its payload: the player's
 *  JSON XOR'd under the host's versioned key and base64'd into
 *  `window.__P`, as backend/src/scraper/direct/direct_test.rs writes
 *  it. */
function zokoanimePlayer(src: string): string {
	const key = Buffer.from('otaku-embed-v1');
	const json = Buffer.from(JSON.stringify({ src, subtitles: [] }));
	const blob = Buffer.from(json.map((b, i) => b ^ key[i % key.length]));
	return `<html><body><script>window.__P="${blob.toString('base64')}";</script></body></html>`;
}

const TYPES: Record<string, string> = {
	'.m3u8': 'application/vnd.apple.mpegurl',
	'.ts': 'video/mp2t',
	'.vtt': 'text/vtt'
};

async function listen(
	host: Asked['host'],
	asked: Asked[],
	handle: (url: URL, req: http.IncomingMessage, res: http.ServerResponse) => void
): Promise<{ origin: string; server: http.Server }> {
	const server = http.createServer((req, res) => {
		const url = new URL(req.url ?? '/', 'http://stand-in');
		asked.push({ host, method: req.method ?? 'GET', url: `${url.pathname}${url.search}`, at: Date.now() });
		handle(url, req, res);
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return { origin: `http://127.0.0.1:${port}`, server };
}

function send(res: http.ServerResponse, status: number, body: string | Buffer = '', type = 'text/html') {
	const bytes = typeof body === 'string' ? Buffer.from(body) : body;
	res.writeHead(status, { 'content-type': type, 'content-length': bytes.length });
	res.end(bytes);
}

/** The episode `pathname` asks for on a site's numbered address. */
function numbered(pathname: string): { mal: number; episode: number; mode: string } | null {
	const m = /^\/stream\/mal\/(\d+)\/(\d+)\/(sub|dub)$/.exec(pathname);
	return m ? { mal: Number(m[1]), episode: Number(m[2]), mode: m[3] } : null;
}

/**
 * Starts the three sites' stand-ins and the media host. `megaplay` and
 * `zokoanime` list the episodes each has (more can be listed later
 * with `list`); `hianime` says how hianime answers, down by default.
 * `holding` names the MyAnimeList entries whose episodes megaplay or
 * zokoanime hold their answer to until `release`; by default, none.
 */
export async function videoSites({
	megaplay = [],
	zokoanime = [],
	hianime = HIANIME_DOWN,
	holding = () => false
}: {
	megaplay?: Listed[];
	zokoanime?: Listed[];
	hianime?: HianimeAnswer | typeof HIANIME_UNREACHABLE;
	holding?: (site: 'megaplay' | 'zokoanime', mal: number) => boolean;
} = {}): Promise<VideoSites> {
	const asked: Asked[] = [];
	const held: (() => void)[] = [];
	let released = false;
	/** Answers a request for an episode with `answer`, now, or once
	 *  released if `holding` names its entry on `site`. */
	const inTurn = (site: 'megaplay' | 'zokoanime', url: URL, res: http.ServerResponse, answer: () => void) => {
		const want = numbered(url.pathname);
		if (released || !want || !holding(site, want.mal)) return answer();
		held.push(() => {
			if (!res.destroyed && !res.writableEnded) answer();
		});
	};
	const release = () => {
		released = true;
		for (const answer of held.splice(0)) answer();
	};
	const lists: Record<'megaplay' | 'zokoanime', Listed[]> = {
		megaplay: [...megaplay],
		zokoanime: [...zokoanime]
	};
	const media = await listen('media', asked, (url, _req, res) => {
		const [, stream, name] = url.pathname.split('/');
		const dirs = STREAMS[stream as StreamName];
		const file = dirs?.map((d) => path.join(d, path.basename(name ?? ''))).find((f) => fs.existsSync(f));
		if (!file) return send(res, 404);
		send(res, 200, fs.readFileSync(file), TYPES[path.extname(file)] ?? 'application/octet-stream');
	});
	const master = (stream: StreamName) => `${media.origin}/${stream}/master.m3u8`;
	const find = (site: 'megaplay' | 'zokoanime', want: { mal: number; episode: number; mode: string }) =>
		lists[site].find((l) => l.mal === want.mal && l.episode === want.episode && l.mode === want.mode);
	// megaplay's media ids: one per listed episode, in the order asked.
	const mediaIds: Listed[] = [];
	const megaplayPlayer = fixture('direct', 'megaplay-player.html');
	const megaplayCard = fixture('direct', 'megaplay-error-card.html');
	const mega = await listen('megaplay', asked, (url, _req, res) => {
		if (url.pathname === '/stream/getSourcesNew') {
			const listed = mediaIds[Number(url.searchParams.get('id')) - 1];
			if (!listed) return send(res, 404);
			const body = JSON.stringify({ sources: { file: master(listed.stream) }, tracks: [] });
			return send(res, 200, body, 'application/json');
		}
		inTurn('megaplay', url, res, () => {
			const want = numbered(url.pathname);
			const listed = want ? find('megaplay', want) : undefined;
			if (!listed) return send(res, 200, megaplayCard);
			let id = mediaIds.indexOf(listed) + 1;
			if (id === 0) id = mediaIds.push(listed);
			send(res, 200, megaplayPlayer.replaceAll('data-id="41019"', `data-id="${id}"`));
		});
	});
	const zokoCard = fixture('direct', 'zokoanime-not-found.html');
	const zoko = await listen('zokoanime', asked, (url, _req, res) => {
		inTurn('zokoanime', url, res, () => {
			const want = numbered(url.pathname);
			const listed = want ? find('zokoanime', want) : undefined;
			send(res, 200, listed ? zokoanimePlayer(master(listed.stream)) : zokoCard);
		});
	});
	const hi = await listen('hianime', asked, (url, _req, res) => {
		if (hianime === HIANIME_UNREACHABLE) return;
		const { status, body = '' } = hianime(url);
		send(res, status, body);
	});
	if (hianime === HIANIME_UNREACHABLE) {
		hi.server.prependListener('connection', (socket: net.Socket) => {
			asked.push({ host: 'hianime', method: 'CONNECT', url: '', at: Date.now() });
			socket.destroy();
		});
	}
	const servers = [media, mega, zoko, hi].map((s) => s.server);
	return {
		named: [`megaplay=${mega.origin}`, `zokoanime=${zoko.origin}`, `hianime=${hi.origin}`].join(','),
		asked,
		askedOf: (host) => asked.filter((a) => a.host === host),
		list: (site, listed) => void lists[site].push(listed),
		release,
		close: () => {
			release();
			for (const s of servers) s.close();
		}
	};
}
