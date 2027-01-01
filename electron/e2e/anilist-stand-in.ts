/**
 * A stand-in for AniList's API, served on this machine, so a spec can
 * see what the packaged app's backend asks AniList, in what order, and
 * hold its answers.
 *
 * The e2e package's backend is a test-run build: in a test run it asks
 * AniList at the loopback origin `ANI_GUI_TEST_ANILIST` names in place
 * of graphql.anilist.co (backend/src/meta/anilist_stand_in.rs), and a
 * launch names it through launchPackagedApp's `anilist` alone. A
 * release is built without the feature and asks AniList itself (the
 * module's release-build test, and the release-shaped jobs' search of
 * its backend for the variable's name).
 *
 * Every request is recorded as it comes, in order, with the kind of
 * read its query names — a show's episode stills (`StreamingEps…`),
 * its banner (`Banner…`), which media record a MyAnimeList id
 * (`MediaIds…`, the card checks' grouping read), or another — and the
 * ids its variables carry. While `holding`, nothing is answered: each
 * answer waits for `release`, after which everything is answered at
 * once: a page of shows as AniList answers shows it knows with no
 * stills and no banner, and a query about one show as it answers an id
 * it does not know. Nothing here reaches beyond this machine.
 */
import http from 'node:http';
import type net from 'node:net';

/** The read a request's query names. */
export type AniListRead = 'stills' | 'banner' | 'grouping' | 'other';

/** One request AniList's stand-in was sent. */
export interface AniListAsked {
	read: AniListRead;
	/** The query's operation name. */
	operation: string;
	/** Every id its variables carry: MyAnimeList ids or AniList ids. */
	ids: number[];
	/** Whether it has been answered yet. */
	answered: boolean;
}

export interface AniListStandIn {
	/** The origin to name in the launch's `anilist`. */
	origin: string;
	/** Every request sent, in the order it came. */
	asked: AniListAsked[];
	/** Answer every request held, and the rest as they come. */
	release: () => void;
	close: () => void;
}

const READS: [RegExp, AniListRead][] = [
	[/^StreamingEps/, 'stills'],
	[/^Banner/, 'banner'],
	[/^MediaIds/, 'grouping']
];

function readOf(operation: string): AniListRead {
	return READS.find(([named]) => named.test(operation))?.[1] ?? 'other';
}

function idsOf(variables: unknown): number[] {
	return Object.values((variables ?? {}) as Record<string, unknown>)
		.flatMap((v) => (Array.isArray(v) ? v : [v]))
		.filter((v): v is number => typeof v === 'number');
}

/** AniList's answer to `query` about `ids`: each id a show of twelve
 *  finished episodes with no stills and no banner, recorded by the
 *  media of the same id. A query naming one show is answered with no
 *  media, as AniList answers an id it does not know. */
function answerOf(query: string, variables: Record<string, unknown>): unknown {
	const byMal = 'malIds' in variables;
	const ids = idsOf(variables);
	if (!/Page\s*\(/.test(query)) return { data: { Media: null } };
	const media = ids.map((id) => ({
		...(byMal ? { idMal: id } : {}),
		id,
		episodes: 12,
		status: 'FINISHED',
		streamingEpisodes: [],
		bannerImage: null
	}));
	return { data: { Page: { pageInfo: { hasNextPage: false }, media } } };
}

/** Starts AniList's stand-in, holding its answers until `release`. */
export async function aniListStandIn(): Promise<AniListStandIn> {
	const asked: AniListAsked[] = [];
	const held: (() => void)[] = [];
	let holding = true;
	const server = http.createServer((req, res) => {
		const chunks: Buffer[] = [];
		req.on('data', (c: Buffer) => chunks.push(c));
		req.on('end', () => {
			let body: { query?: string; variables?: Record<string, unknown> } = {};
			try {
				body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			} catch {
				// Recorded as another read, and answered with nothing.
			}
			const query = body.query ?? '';
			const variables = body.variables ?? {};
			const operation = /query\s+(\w+)/.exec(query)?.[1] ?? '';
			const entry: AniListAsked = {
				read: readOf(operation),
				operation,
				ids: idsOf(variables),
				answered: false
			};
			asked.push(entry);
			const send = () => {
				entry.answered = true;
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end(JSON.stringify(answerOf(query, variables)));
			};
			if (holding) held.push(send);
			else send();
		});
	});
	await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
	const { port } = server.address() as net.AddressInfo;
	return {
		origin: `http://127.0.0.1:${port}`,
		asked,
		release: () => {
			holding = false;
			for (const send of held.splice(0)) send();
		},
		close: () => {
			server.closeAllConnections();
			server.close();
		}
	};
}
