/**
 * A page that draws a placeholder while it reads lands without moving
 * what is already on screen.
 *
 * The cases are the places that moved when this spec was written, each
 * in the conditions that moved it (a survey of the app's placeholders
 * at three window sizes, in English, Spanish, Portuguese and Russian
 * and with DejaVu as the machine's only fonts, before the app shipped
 * its own faces; the survey itself is not part of this spec, which
 * runs only the cases below):
 *
 *   - A show's page while the show is read: its band and the poster's
 *     frame stand where the page then puts them. At the smallest
 *     window a language whose buttons wrap made the masthead's words
 *     taller than the poster, which stood at their foot and so dropped
 *     (Spanish); at a desktop size the placeholder was shorter than the
 *     window, and the page's scrollbar arriving with the page narrowed
 *     the window's width, the band's height with it.
 *   - A show's page while its availability is read: the button row's
 *     placeholder is as tall as the buttons that then stand there,
 *     wrapped as they wrap, so nothing under it moves (Spanish and
 *     Portuguese at the smallest window, and English with its letters
 *     set wider, as a wider face draws them (./wider-letters): it moved
 *     in DejaVu Sans when machines drew their own fonts).
 *   - A show's page for a show the history has watched, while where
 *     Play goes is asked: the placeholder says a plain "Play" and the
 *     button then names the episode ("Continue · Episode 9"), wider,
 *     which put Download on a row of its own at the smallest window and
 *     moved everything under the row (in every language, the video
 *     sources' switch off or on). The placeholder is laid out with the
 *     label the button will most likely name, its words not drawn, so
 *     it wraps where the button will, and keeps that box while it
 *     waits. The check lands before where Play goes is answered, and
 *     the button stands meanwhile as a plain "Play" laid out the same
 *     way, so nothing moves between the two answers either: walked on
 *     a visit that asks where Play goes, which in practice is the first
 *     window size, the smallest (a later visit answers it from what was
 *     kept, and has no between). A show
 *     watched to its last episode names that one again ("Replay ·
 *     Episode 12"), and so does an airing show watched to its last
 *     aired one: the check counts 12 episodes, Kitsu announces 24, 10
 *     have aired, and Play names the 10th again rather than an 11th that has not
 *     aired. With the switch on, a Play that turns out held says so on
 *     a second line, and the placeholder and every Play keep room for
 *     it. Walked at the smallest window and the largest, with three
 *     moves pinned as measured: Spanish and Portuguese wrap the held
 *     words onto a third line at the smallest window, held episodes'
 *     tiles grow (./episode-meta-fit), and, with the switch off, a
 *     Play that could not ask where it goes says so on
 *     a second line that no placeholder kept room for. That last move
 *     is intended: with the switch off no Play keeps room for a second
 *     line. It is walked in all four languages and pinned per window
 *     size as measured (at the largest the show's title, centred
 *     beside the poster, rises by half a pixel with it). With the
 *     switch on the second line's room is kept, and only the third
 *     line Spanish and Portuguese wrap onto at the smallest window
 *     moves the row, as a held Play's words do.
 *   - A show's page while its episodes are read: the episode list's
 *     heading row is as tall without its jump field as with it, and
 *     the list's placeholder holds as many tiles as the page shows
 *     episodes there, each as tall as a tile with a one-line title, so
 *     for these episodes the list and what follows it stay.
 *   - The player while the show and its episodes are read: the row
 *     naming what plays is as tall before the show's poster arrives as
 *     after, so the episode list under it stays.
 *   - The top bar's search field, in every case, keeps its box. On the
 *     show's page and the player the trail beside it says "Anime"
 *     while the show is read and names the show once it lands, and
 *     the field gave the longer trail room by narrowing, its leading
 *     edge (the icon, the placeholder's words) moving across the bar,
 *     at the smallest window. In the other cases the show has been
 *     read already and the trail does not change.
 *
 * A case that moved only under a condition first says it holds (the
 * buttons wrapped, the masthead's words outgrew the poster, the
 * buttons are drawn wider, the scrollbar arrived with the page), so a run
 * in which nothing wrapped fails by name instead of passing without
 * having tested anything. The episodes and the player moved under no
 * condition but the read itself.
 *
 * Each case holds the read, waits for every other read of the API the
 * page makes to be over and the page to be still, marks where everything on the page stands
 * from the placeholder's top down, lets the read through, waits for
 * the page to come to rest again (between the two, too, for a case
 * that holds its reads in two stages) and asserts that nothing still on
 * the page moved, naming what did and by how much, then that the
 * search field kept its box. A placeholder is
 * replaced, not moved: what it drew is not
 * compared, except the band and the poster's frame on a show's page,
 * which stand in for the page's own and are compared by place. What
 * stands above the placeholder is not walked; the cases of Play naming
 * an episode compare the show's title too, the one box above the row
 * that moved with it. Their placeholder lays out words it never draws,
 * and they check that none of them is drawn.
 *
 * Every API request is stubbed; nothing leaves the machine.
 */
import { type ElectronApplication, type Page, type Request } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	appInfo,
	continueKitsuEpisode6,
	defaultSettings,
	topRated,
	trending
} from './fixtures/kitsu';
import { SWITCH_STATES, expectSwitch, sourcesSwitch } from './flags-file';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { answer } from './stubs';
import { widened, widerLetters, WIDER_EM } from './wider-letters';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const show = {
	...topRated[0],
	id: '42',
	canonical_title: 'Saga: Second Arc',
	subtype: 'TV',
	episode_count: 12
};
const episodes = Array.from({ length: 12 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));
/** A show one episode past a page: its second page holds two. */
const shortShow = { ...show, id: '43', canonical_title: 'Saga: Third Arc', episode_count: 14 };
const shortEpisodes = Array.from({ length: 14 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep43-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));
const similar = [
	'Cowboy Bebop',
	'Monster',
	'Mushishi',
	'Vinland Saga',
	'Steins;Gate',
	'Frieren'
].map((title, i) => ({
	...trending[0],
	id: String(400 + i),
	canonical_title: title,
	subtype: 'TV'
}));

/** The reads a case holds, in stages: each stage's reads are let
 *  through together, the first stage's first. */
class Held {
	private stages: { paths: RegExp[]; open: () => void; gate: Promise<void>; asked: number }[] = [];
	/** The requests waiting at a gate. */
	waiting = new Set<Request>();
	hold(...stages: RegExp[][]) {
		this.stages = stages.map((paths) => {
			let open = () => {};
			const gate = new Promise<void>((r) => (open = r));
			return { paths, open, gate, asked: 0 };
		});
	}
	/** How often a read the first stage holds was asked. */
	get asked() {
		return this.askedAt(0);
	}
	askedAt(stage: number) {
		return this.stages[stage]?.asked ?? 0;
	}
	release(stage = 0) {
		const s = this.stages[stage];
		if (!s) return;
		s.paths = [];
		s.open();
	}
	/** Whether a stage still out holds `p`. */
	holds(p: string) {
		return this.stages.some((x) => x.paths.some((r) => r.test(p)));
	}
	/** Holds `request`, to `p`, while a stage holding it is out. */
	async pass(request: Request, p: string) {
		const s = this.stages.find((x) => x.paths.some((r) => r.test(p)));
		if (!s) return;
		s.asked += 1;
		this.waiting.add(request);
		try {
			await s.gate;
		} finally {
			this.waiting.delete(request);
		}
	}
}

/** The page's reads of the API that are not over yet, seen two ways.
 *
 * In the page: every `fetch` it starts to the API is noted as it is
 * started and struck off when its promise settles. A look made in the
 * page is ordered with the page's own calls, so a read started before
 * the look is either in it or already answered; and the stubs below
 * answer a request only once the browser has reported it here, so an
 * answered one is in the browser's view until its body has arrived.
 *
 * In the browser: every request to the API (a picture or an event
 * stream too, which are not a `fetch`) from the browser's report of it
 * until its body has arrived or it failed. A request the page has made
 * but the browser has not reported yet is not among these. The view
 * starts with the document under test: a request of the app's first
 * document is not in it. */
class Reads {
	private open = new Set<Request>();
	/** The browser's reports of requests to the API so far. */
	reported = 0;
	constructor(private page: Page) {
		page.on('request', (r) => {
			if (!new URL(r.url()).pathname.startsWith('/api/')) return;
			this.open.add(r);
			this.reported += 1;
		});
		const done = (r: Request) => this.open.delete(r);
		page.on('requestfinished', done);
		page.on('requestfailed', done);
	}
	/** Notes the page's fetches; before the document under test. */
	static watch(page: Page) {
		return page.addInitScript(() => {
			const native = window.fetch;
			const out = new Map<number, string>();
			let started = 0;
			(window as unknown as { __apiReads: () => unknown }).__apiReads = () => ({
				started,
				out: [...out.values()]
			});
			window.fetch = function (input: RequestInfo | URL, init?: RequestInit) {
				let path: string | null = null;
				try {
					path = new URL(input instanceof Request ? input.url : String(input), location.href)
						.pathname;
				} catch {
					// Not a URL this page can read: not one of its API reads.
				}
				const reply = native.call(window, input, init);
				if (path === null || !path.startsWith('/api/')) return reply;
				const id = ++started;
				out.set(id, path);
				// The app's own promise is the one it would have had: one it
				// neither awaits nor catches still rejects unhandled.
				return reply.then(
					(r) => {
						out.delete(id);
						return r;
					},
					(e) => {
						out.delete(id);
						throw e;
					}
				);
			} as typeof fetch;
		});
	}
	/** The reads not over yet but those `held` holds, by path, and how
	 *  many reads there have been so far, started in the page and
	 *  reported by the browser. */
	async pending(held: Held) {
		const page = await this.page.evaluate(() =>
			(window as unknown as { __apiReads: () => { started: number; out: string[] } }).__apiReads()
		);
		const browser = [...this.open]
			.filter((r) => !held.waiting.has(r))
			.map((r) => new URL(r.url()).pathname);
		const out = [...new Set([...page.out.filter((p) => !held.holds(p)), ...browser])].sort();
		return { reads: page.started + this.reported, out };
	}
}

type Launch = {
	locale: string;
	wider?: boolean;
	/** The video sources' rollout switch: off unless said. */
	on?: boolean;
	/** The last episode the history has watched of the show, and the
	 *  count the catalogue answers for it (12 unless said). */
	watched?: number;
	count?: number;
	/** The show is airing: Kitsu announces 24 episodes, and the
	 *  schedule says this many have aired, the next one a year off. */
	aired?: number;
	/** Where Play goes cannot be asked: every steps question is
	 *  refused, so the page says it could not check. */
	stepsDown?: boolean;
};

/** Play's label replaying `episode`, in `locale`, as a pattern. */
function replayOf(locale: string, episode: number): RegExp {
	const file = path.join(__dirname, '..', '..', 'frontend', 'messages', locale, 'detail.json');
	const text = (JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, string>)
		.play_button_replay;
	if (typeof text !== 'string') throw new Error(`no detail.play_button_replay in ${locale}`);
	const label = text.replace('{episode}', String(episode));
	return new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
}

/** When an airing show's next episode airs: a year off. */
const AIRS_AT = Math.floor(Date.UTC(new Date().getUTCFullYear() + 1, 8, 28, 12) / 1000);

async function launchOnce(held: Held, l: Launch, onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-e2e-land-in-place-${process.pid}-${Date.now()}`);
	fs.mkdirSync(path.join(tmp, 'config', 'ani-gui'), { recursive: true });
	fs.writeFileSync(path.join(tmp, 'config', 'ani-gui', 'config.toml'), `locale = "${l.locale}"\n`);
	const env: Record<string, string> = {
		...(process.env as Record<string, string>),
		XDG_STATE_HOME: path.join(tmp, 'state'),
		XDG_CONFIG_HOME: path.join(tmp, 'config'),
		XDG_CACHE_HOME: path.join(tmp, 'cache'),
		XDG_DATA_HOME: path.join(tmp, 'data'),
		ANI_GUI_UNATTENDED: '1'
	};
	const app = await launchPackagedApp(env, { profile: tmp, ...sourcesSwitch(tmp, l.on ?? false) });
	onLaunch(app);
	const page = await appWindow(app);
	await expectSwitch(page, l.on ?? false);
	await Reads.watch(page);
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (b: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(b) });
		await held.pass(r.request(), p);
		if (p === '/api/availability/steps' && l.stepsDown) return r.abort('connectionrefused');
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j({ ...defaultSettings, locale: l.locale });
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === `/api/kitsu/anime/${show.id}`) {
			return j(l.aired ? { ...show, status: 'current', episode_count: 24 } : show);
		}
		if (p === `/api/kitsu/airing/${show.id}` && l.aired) {
			return j({
				aired: l.aired,
				next_episode: l.aired + 1,
				next_airing_at: AIRS_AT,
				upcoming: [{ episode: l.aired + 1, airing_at: AIRS_AT }]
			});
		}
		if (p === `/api/kitsu/episodes/${show.id}`) return j(episodes);
		if (p === `/api/kitsu/anime/${shortShow.id}`) return j(shortShow);
		// Kitsu's pages are 20 episodes long: all 14 are on its first.
		if (p === `/api/kitsu/episodes/${shortShow.id}`) {
			const kitsuPage = new URL(r.request().url()).searchParams.get('page') ?? '1';
			return j(kitsuPage === '1' ? shortEpisodes : []);
		}
		if (p === `/api/kitsu/franchise/${shortShow.id}/first-hop`) return j({ signal: 'none' });
		if (p === '/api/availability') {
			const short = /"43"/.test(r.request().postData() ?? '');
			return j({
				available: true,
				episode_count: short ? 14 : (l.count ?? 12),
				extra_episodes: []
			});
		}
		if (p === '/api/kitsu/search') return j(similar);
		if (p === `/api/kitsu/franchise/${show.id}/first-hop`) return j({ signal: 'none' });
		if (p === '/api/history') return j([]);
		if (p === `/api/history/by-kitsu/${show.id}` && l.watched) {
			return j({
				ep_no: String(l.watched),
				id: 'source:saga-second-arc',
				title: show.canonical_title,
				kitsu_id: show.id
			});
		}
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/update-check') return answer(r, { status: 204 });
		if (p.startsWith('/api/play/stream')) return answer(r, { status: 503 });
		return j(null);
	});
	const home = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	const reads = new Reads(page);
	await page.goto(home, { waitUntil: 'domcontentloaded' });
	await page.locator('main.content').waitFor();
	return { app, page, reads };
}

async function launch(held: Held, l: Launch) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(held, l, (app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				if (dead) await stopDeadApp(dead);
			}
		}
	);
}

/** Resizes the window and waits until the page has held the size for
 *  five looks in a row (the app's own maximize can land late). */
async function resize(app: ElectronApplication, page: Page, width: number, height: number) {
	const win = await app.browserWindow(page);
	let held = 0;
	for (let i = 0; i < 100; i++) {
		const ok = await page.evaluate(
			(s) => window.innerWidth === s.width && window.innerHeight === s.height,
			{ width, height }
		);
		held = ok ? held + 1 : 0;
		if (held === 5) return;
		if (!ok) {
			await win.evaluate(
				(w, size) => {
					if (w.isMaximized()) w.unmaximize();
					w.setContentSize(size.width, size.height);
				},
				{ width, height }
			);
		}
		await page.waitForTimeout(200);
	}
	throw new Error(`the window never held ${width}x${height}`);
}

/** Follows `href` inside the app, as a press on a link would. */
async function follow(page: Page, href: string) {
	await page.evaluate((to) => {
		const a = document.createElement('a');
		a.href = to;
		document.body.appendChild(a);
		a.click();
		a.remove();
	}, href);
	await expect.poll(() => new URL(page.url()).pathname).toBe(href.split('?')[0]);
}

/** Waits until nothing with an end is still animating. */
async function settled(page: Page, timeout?: number, message?: string) {
	await expect
		.poll(
			() =>
				page.evaluate(() =>
					document
						.getAnimations()
						.every(
							(a) =>
								a.playState !== 'running' ||
								!Number.isFinite(Number(a.effect?.getComputedTiming().endTime))
						)
				),
			{ timeout, message }
		)
		.toBe(true);
}

/** Waits until the page is at rest: every read of the API it started
 *  is over (answered, body and all, or failed), but those the case
 *  holds; two frames have passed since; nothing with an end is
 *  animating; and the page made no read meanwhile. Each sign is waited
 *  on, not a time: under load, a page takes as long as it takes. What
 *  this cannot see is a read the page starts after the last look, from
 *  a timer or a later frame, nor a picture or an event stream whose
 *  request the browser has not reported by then (see Reads). */
async function atRest(page: Page, reads: Reads, held: Held, what: string) {
	const deadline = Date.now() + 15_000;
	const left = () => deadline - Date.now();
	let last = await reads.pending(held);
	for (;;) {
		if (left() <= 0) {
			throw new Error(
				`${what}: the page kept reading for 15 s; out at the last look: ${JSON.stringify(last.out)}`
			);
		}
		await expect
			.poll(async () => (last = await reads.pending(held)).out, {
				message: `${what}: the reads still out`,
				timeout: left()
			})
			.toEqual([]);
		const before = last.reads;
		// The page lays out and paints what the answers brought.
		const framed = await page.evaluate(
			(ms) =>
				new Promise<boolean>((r) => {
					setTimeout(() => r(false), ms);
					requestAnimationFrame(() => requestAnimationFrame(() => r(true)));
				}),
			Math.max(1_000, left())
		);
		if (!framed) throw new Error(`${what}: the page drew no frames`);
		await settled(page, Math.max(1, left()), `${what}: something is still animating`);
		last = await reads.pending(held);
		if (last.reads === before && last.out.length === 0) return;
	}
}

/** Notes where every box that paints something stands, from the top
 *  of `from`'s first match down. */
function mark(page: Page, from: string) {
	return page.evaluate((sel) => {
		const top = document.querySelector(sel)!.getBoundingClientRect().top + window.scrollY;
		const marks = new Map<Element, { x: number; y: number; h: number }>();
		for (const el of document.querySelectorAll('main *')) {
			const r = el.getBoundingClientRect();
			if (r.width === 0 || r.height === 0 || r.top + window.scrollY < top - 0.5) continue;
			// A box that draws nothing of its own (no words, no fill, no
			// border, no image) is not seen to move.
			const css = getComputedStyle(el);
			const words = [...el.childNodes].some(
				(n) => n.nodeType === Node.TEXT_NODE && n.textContent!.trim() !== ''
			);
			const fill = css.backgroundColor !== 'rgba(0, 0, 0, 0)' || css.backgroundImage !== 'none';
			const edge = parseFloat(css.borderTopWidth) > 0 || parseFloat(css.borderBlockEndWidth) > 0;
			const image = ['IMG', 'SVG', 'svg', 'VIDEO', 'INPUT', 'BUTTON'].includes(el.tagName);
			if (!(words || fill || edge || image) || css.visibility === 'hidden') continue;
			marks.set(el, { x: r.left, y: r.top + window.scrollY, h: r.height });
		}
		(window as unknown as { __marks: typeof marks }).__marks = marks;
		// Where what the marking started from ended: what a row's growth
		// moves stood below it.
		(window as unknown as { __rowEnd: number }).__rowEnd =
			document.querySelector(sel)!.getBoundingClientRect().bottom + window.scrollY;
		return marks.size;
	}, from);
}

/** A move a case is known to make: what stood below the box the
 *  marking started from moves down by `row`, pinned as measured, and
 *  the show's title (`heading`) by `title`; and,
 *  with `heldTiles`, what stood below a row of episode tiles holding
 *  one that turns out held moves down by as much as that tile grew,
 *  for each such row above it (how much a held tile may grow is
 *  ./episode-meta-fit's to pin). */
type Pinned = { row: number; heldTiles: boolean; title?: number };
const STAYS: Pinned = { row: 0, heldTiles: false };

/** What moved since `mark` other than as pinned, among the boxes still
 *  on the page. */
function moved(page: Page, pinned: Pinned = STAYS) {
	return page.evaluate((pin: Pinned) => {
		const { __marks: marks, __rowEnd: rowEnd } = window as unknown as {
			__marks: Map<Element, { x: number; y: number; h: number }>;
			__rowEnd: number;
		};
		// Where each row holding a tile that turns out held ended when
		// marked, and how much that tile grew.
		const heldRows = new Map<number, number>();
		for (const [el, was] of marks) {
			if (
				pin.heldTiles &&
				el.isConnected &&
				el.matches('.ep-tile') &&
				el.querySelector('.ep-held-label')
			) {
				const end = Math.round(was.y + was.h);
				const grew = el.getBoundingClientRect().height - was.h;
				heldRows.set(end, Math.max(heldRows.get(end) ?? 0, grew));
			}
		}
		const out: string[] = [];
		for (const [el, was] of marks) {
			if (!el.isConnected) continue;
			const r = el.getBoundingClientRect();
			const dx = Math.round((r.left - was.x) * 2) / 2;
			const dy = Math.round((r.top + window.scrollY - was.y) * 2) / 2;
			let by = was.y >= rowEnd - 0.5 ? pin.row : 0;
			for (const [end, grew] of heldRows) if (was.y >= end - 0.5) by += grew;
			by = Math.round(by * 2) / 2;
			if (dx !== 0 || dy !== by) {
				const cls = typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '';
				const as = by === 0 ? '' : ` (pinned 0,${by})`;
				out.push(`${el.tagName.toLowerCase()}.${cls} moved ${dx},${dy}${as}`);
			}
		}
		return out.slice(0, 8);
	}, pinned);
}

/** The words laid out under every match of `sel`, and those of them
 *  drawn: text, or an element's generated `::before` content, whose
 *  element's computed visibility is not hidden. */
function drawnWords(page: Page, sel: string) {
	return page.evaluate((s) => {
		const words = { laidOut: 0, drawn: [] as string[] };
		const note = (text: string, el: Element) => {
			if (!text) return;
			words.laidOut += 1;
			if (getComputedStyle(el).visibility !== 'hidden') words.drawn.push(text);
		};
		for (const root of document.querySelectorAll(s)) {
			for (const el of [root, ...root.querySelectorAll('*')]) {
				// A string's quotes are part of its computed value; the
				// first string is what is drawn (any after a "/" is the
				// text read out instead).
				const drawn = /^"((?:[^"\\]|\\.)*)"/.exec(getComputedStyle(el, '::before').content);
				if (drawn) note(drawn[1].trim(), el);
				for (const n of el.childNodes) {
					if (n.nodeType === Node.TEXT_NODE) note(n.textContent!.trim(), el);
				}
			}
		}
		return words;
	}, sel);
}

/** `sel` lays out words, and draws none of them. */
async function expectUndrawn(page: Page, sel: string) {
	const words = await drawnWords(page, sel);
	expect(words.laidOut, `${sel} lays out words, so the case is made`).toBeGreaterThan(0);
	expect(words.drawn, `${sel} draws no words`).toEqual([]);
}

/** Where a show page's title stands, to the half pixel: above the
 *  button row, so not among what `mark` walks. */
function titleTop(page: Page) {
	return page.evaluate(() => {
		const r = document.querySelector('main .masthead h1.title')!.getBoundingClientRect();
		return Math.round((r.top + window.scrollY) * 2) / 2;
	});
}

/** The first match of `sel`'s size, to the half pixel. */
function size(page: Page, sel: string) {
	return page.evaluate((s) => {
		const r = document.querySelector(s)!.getBoundingClientRect();
		const half = (n: number) => Math.round(n * 2) / 2;
		return { w: half(r.width), h: half(r.height) };
	}, sel);
}

/** The top bar's search field's box. The trail beside it is the
 *  page's to change, by naming itself once its read lands; the field
 *  is not, and must not move when it does. */
function searchBox(page: Page) {
	return page.evaluate(() => {
		const half = (n: number) => Math.round(n * 2) / 2;
		const r = document.querySelector('.topbar-search')!.getBoundingClientRect();
		return { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) };
	});
}

/** The band's and the poster frame's boxes on a show's page. */
function frame(page: Page) {
	return page.evaluate(() => {
		const half = (n: number) => Math.round(n * 2) / 2;
		const box = (s: string) => {
			const r = document.querySelector(s)?.getBoundingClientRect();
			return r ? { x: half(r.x), y: half(r.y), w: half(r.width), h: half(r.height) } : null;
		};
		return { band: box('main .hero'), poster: box('main .masthead .poster-frame') };
	});
}

type Case = {
	title: string;
	launch: Launch;
	sizes: [number, number][];
	url: string;
	hold: RegExp[];
	/** Reads held after `hold` is let through, let through once the
	 *  page draws `drawn` between the two: nothing moves then either. */
	then?: { hold: RegExp[]; drawn: string; undrawn?: string };
	/** Drawn while held. */
	waiting: string;
	/** Where marking starts: the waiting placeholder's top unless said. */
	from?: string;
	/** Drawn once let through. */
	landed: string;
	/** The show page's band and poster frame are compared too. */
	frame?: boolean;
	/** Drawn with no edge while held: a placeholder's fill alone. */
	edgeless?: string;
	/** What makes the case: once landed, `box` is taller than `than`
	 *  times `by`. */
	taller?: { box: string; than: string; by: number; says: string; at?: number };
	/** The show page's title, above the walked boxes, is compared too:
	 *  it stays between the stages, and once landed but by `pinned`'s
	 *  `title`. */
	heading?: boolean;
	/** Laid out but never drawn: no words under it are visible while
	 *  held (and under `then.undrawn` between the two stages). */
	undrawn?: string;
	/** What `landed` says once the page has all it waits for: Play
	 *  names its episode only after the count is in and where it goes
	 *  has been asked. */
	says?: RegExp;
	/** The placeholder fits the window and the landed page does not:
	 *  the scrollbar arrives with the page. */
	scrollArrives?: boolean;
	/** What makes a case with wider letters: once landed, this is drawn
	 *  wider by the stress. */
	widened?: string;
	/** A move the case is known to make at a window size, pinned as
	 *  measured (`moved`). Nothing moves unless said. */
	pinned?: (width: number) => Pinned;
};

const showDetail = /^\/api\/kitsu\/anime\/42$/;
const BUTTONS_WRAP = {
	box: '.actions',
	than: '.actions button.btn',
	by: 1.5,
	says: 'the buttons take two rows'
};
const CASES: Case[] = [
	{
		title: "a show's page, in Spanish at the smallest window",
		launch: { locale: 'es-419' },
		sizes: [[960, 600]],
		url: '/anime/42',
		hold: [showDetail],
		waiting: 'main .poster-skeleton',
		landed: 'main h1',
		frame: true,
		taller: {
			box: 'main .masthead-text',
			than: 'main .masthead .poster-frame',
			by: 1,
			says: "the masthead's words are taller than the poster"
		}
	},
	{
		title: "a show's page, at desktop sizes",
		launch: { locale: 'en' },
		sizes: [
			[1280, 800],
			[1920, 1080]
		],
		url: '/anime/42',
		hold: [showDetail],
		waiting: 'main .poster-skeleton',
		landed: 'main h1',
		frame: true,
		scrollArrives: true
	},
	...SWITCH_STATES.flatMap(({ on, label }): Case[] => [
		...(['es-419', 'pt-BR'] as const).map(
			(locale): Case => ({
				title: `a show's buttons, in ${locale} at the smallest window${label}`,
				launch: { locale, on },
				sizes: [[960, 600]],
				url: '/anime/42',
				hold: [/^\/api\/availability$/],
				waiting: '.actions-loading',
				landed: '.actions button.btn',
				taller: BUTTONS_WRAP,
				edgeless: '.actions-loading .action-skel'
			})
		),
		{
			title: `a show's buttons, with wider letters at the smallest window${label}`,
			launch: { locale: 'en', wider: true, on },
			sizes: [[960, 600]],
			url: '/anime/42',
			hold: [/^\/api\/availability$/],
			waiting: '.actions-loading',
			landed: '.actions button.btn',
			widened: '.actions button.btn'
		}
	]),
	// A show the history has watched to episode 8: Play names where it
	// goes once the catalogue's count is in and where it goes is
	// answered, the next episode when it plays (12 counted), and stays
	// put between the two answers too. Watched to its 12th of 12, Play
	// names the 12th again; so it does for an airing show watched to
	// the last episode aired, the 10th, though Kitsu announces 24. With
	// the switch off, a count of 7 caps it;
	// with the switch on, it holds the episode, and Play says so on a
	// second line. In each language, at the smallest window and the
	// largest, nothing under the row moves, with two moves pinned as
	// measured. Spanish and Portuguese at the smallest window wrap the
	// held words onto a third line, and the row grows by it. And the
	// held episodes' tiles say so on two lines (./episode-meta-fit), so
	// the tiles after them stand lower.
	...SWITCH_STATES.flatMap(({ on, label }) =>
		(['en', 'es-419', 'pt-BR', 'ru'] as const).flatMap((locale) =>
			(
				[
					{ watched: 8, count: 12 },
					{ watched: 8, count: 7 },
					{ watched: 12, count: 12 },
					{ watched: 10, count: 12, aired: 10 }
				] as const
			).map(
				({ watched, count, ...more }): Case => ({
					title: `a show's buttons, Play naming an episode, ${watched} watched, ${count} counted${'aired' in more ? `, airing with ${more.aired} aired of 24` : ''}, in ${locale}${label}`,
					launch: { locale, on, watched, count, ...more },
					sizes: [
						[960, 600],
						[1920, 1080]
					],
					url: '/anime/42',
					hold: [/^\/api\/availability$/],
					// Where Play goes is asked once the check is in: the
					// button stands in the row, a plain "Play", meanwhile.
					then: {
						hold: [/^\/api\/availability\/steps$/],
						drawn: '.actions button.btn',
						undrawn: '.play-sizer'
					},
					undrawn: '.action-skel',
					heading: true,
					// At the smallest window the named Play puts Download on
					// a row of its own: the case is made there.
					taller: { ...BUTTONS_WRAP, at: 960 },
					waiting: '.actions-loading',
					// Landed once Play names its episode: not while it is laid
					// out by the label it most likely names (`.play-sizer`,
					// whose words are hidden), the plain "Play" between.
					landed:
						on && count === 7
							? '.actions button.btn-held'
							: '.actions button.btn:not(:has(.play-sizer))',
					// The airing show's Play names the 10th again ("Replay ·
					// Episode 10"), not an 11th that has not aired: the check
					// counts 12, so only the aired count stops it.
					says: 'aired' in more ? replayOf(locale, 10) : /\d/,
					pinned:
						on && count === 7
							? (width) => ({
									row: width === 960 && (locale === 'es-419' || locale === 'pt-BR') ? 12 : 0,
									heldTiles: true
								})
							: undefined
				})
			)
		)
	),
	// Where Play goes cannot be asked: past its short waits Play says so
	// on a second line ("Couldn't check right now · Check again"). With
	// the switch on, the room kept for a held line holds it, and only
	// the third line Spanish and Portuguese wrap onto at the smallest
	// window moves the row. With it off no Play keeps that room, which
	// is intended, and the row grows by the line, pinned as measured.
	...SWITCH_STATES.flatMap(({ on, label }) =>
		(['en', 'es-419', 'pt-BR', 'ru'] as const).map(
			(locale): Case => ({
				title: `a show's buttons, Play saying it could not check, in ${locale}${label}`,
				launch: { locale, on, watched: 8, count: 12, stepsDown: true },
				sizes: [
					[960, 600],
					[1920, 1080]
				],
				url: '/anime/42',
				hold: [/^\/api\/availability$/],
				waiting: '.actions-loading',
				undrawn: '.action-skel',
				heading: true,
				landed: '.actions button.btn:has(.play-held)',
				// With the switch off the second line grows the row: 6.5px at
				// the smallest window, 6px at the largest, where the row
				// stands at another fraction of a pixel and the title,
				// centred beside the poster, rises by half a pixel. Spanish
				// and Portuguese at the smallest window wrap the words onto a
				// third line, 12px more, with the switch on as well (as a held
				// Play's words do above).
				pinned: (width) => {
					const third = width === 960 && (locale === 'es-419' || locale === 'pt-BR') ? 12 : 0;
					if (on) return { row: third, heldTiles: false };
					return width === 960
						? { row: 6.5 + third, heldTiles: false }
						: { row: 6, heldTiles: false, title: -0.5 };
				}
			})
		)
	),
	{
		title: "a show's episodes",
		launch: { locale: 'en' },
		sizes: [
			[960, 600],
			[1920, 1080]
		],
		url: '/anime/42',
		hold: [/^\/api\/kitsu\/episodes\/42$/],
		waiting: '.ep-tile-skel',
		from: '.body-col-episodes',
		landed: '.ep-grid .ep-tile:not(.ep-tile-skel)'
	},
	{
		title: "a show's episodes, opened at the second page",
		launch: { locale: 'en' },
		sizes: [[1920, 1080]],
		url: `/anime/${shortShow.id}?page=2`,
		hold: [/^\/api\/kitsu\/episodes\/43$/],
		waiting: '.ep-tile-skel',
		from: '.body-col-episodes',
		landed: '.ep-grid .ep-tile:not(.ep-tile-skel)'
	},
	{
		title: 'the player',
		launch: { locale: 'en' },
		sizes: [
			[960, 600],
			[1920, 1080]
		],
		url: '/play/42?episode=1',
		hold: [showDetail, /^\/api\/kitsu\/episodes\/42$/],
		waiting: '.ep-section .ep-list-empty',
		from: '.ep-section',
		landed: '.ep-section ol li'
	}
];

for (const c of CASES) {
	test(`what is on screen stays when the read lands: ${c.title}`, async () => {
		test.setTimeout(180_000);
		const held = new Held();
		const { app, page, reads } = await launch(held, c.launch);
		let betweens = 0;
		try {
			await page.emulateMedia({ reducedMotion: 'no-preference' });
			expect(await page.evaluate(() => document.documentElement.lang)).toBe(c.launch.locale);
			if (c.launch.wider) await widerLetters(page, true);
			for (const [width, height] of c.sizes) {
				await follow(page, '/about');
				await resize(app, page, width, height);
				held.hold(c.hold, c.then?.hold ?? []);
				await follow(page, c.url);
				await expect.poll(() => held.asked).toBeGreaterThan(0);
				await page.locator(c.waiting).first().waitFor();
				// The placeholder as it is first drawn keeps that size while
				// it waits: a guard that nothing reshapes it, such as a read
				// landing meanwhile. (The stubs answer the history's row at
				// once, so here none lands late.) Where it stands is not
				// compared: the page is still settling in.
				const drawn = await size(page, c.waiting);
				// Every other read of the API the page makes is over first.
				await atRest(page, reads, held, 'the page beside the held read');
				const before = c.frame ? await frame(page) : null;
				const scrolls = () =>
					page.evaluate(() => document.documentElement.scrollHeight > window.innerHeight);
				if (c.scrollArrives) {
					expect(await scrolls(), `the placeholder fits ${width}x${height}`).toBe(false);
				}
				if (c.edgeless) {
					const edges = await page.evaluate(
						(q: string) =>
							[...document.querySelectorAll(q)].map((e) => getComputedStyle(e).borderTopColor),
						c.edgeless
					);
					expect(edges.length).toBeGreaterThan(0);
					for (const edge of edges)
						expect(edge, 'the placeholder draws no edge').toBe('rgba(0, 0, 0, 0)');
				}
				expect(await size(page, c.waiting), `the placeholder at ${width}x${height}`).toEqual(drawn);
				if (c.undrawn) await expectUndrawn(page, c.undrawn);
				const title = c.heading ? await titleTop(page) : null;
				expect(await mark(page, c.from ?? c.waiting)).toBeGreaterThan(0);
				const search = await searchBox(page);
				held.release();
				const landed = page
					.locator(c.landed)
					.filter(c.says ? { hasText: c.says } : {})
					.first();
				// The first stage's reads landed. Where the page asks the
				// second's, what it draws between the two stays. (A visit
				// after the first may answer it from what was kept, and
				// then there is no between.)
				// (A Play that cannot ask says so only past its short waits.)
				await expect
					.poll(async () => held.askedAt(1) > 0 || (await landed.isVisible()), {
						timeout: c.launch.stepsDown ? 30_000 : undefined
					})
					.toBe(true);
				if (c.then && held.askedAt(1) > 0) {
					betweens += 1;
					await page.locator(c.then.drawn).first().waitFor();
					// Every read but the second stage's is over.
					await atRest(page, reads, held, 'the page between the two answers');
					// Still between: Play waits for where it goes (an answer
					// held too long would have it say it could not check).
					await expect(page.locator(c.then.drawn).first()).toHaveAttribute('aria-busy', 'true');
					expect(
						await moved(page, { row: 0, heldTiles: c.pinned?.(width).heldTiles ?? false }),
						`between the two at ${width}x${height}`
					).toEqual([]);
					if (c.then.undrawn) await expectUndrawn(page, c.then.undrawn);
					if (title !== null) expect(await titleTop(page), 'the title, between').toBe(title);
				}
				// The second stage is let through whether or not it was walked:
				// a read of it the page makes later is then waited for like any
				// other, not held out of sight at the gate.
				held.release(1);
				await landed.waitFor();
				await atRest(page, reads, held, 'the page once the read lands');
				if (c.scrollArrives) {
					expect(await scrolls(), `the page outgrows ${width}x${height}`).toBe(true);
				}
				if (c.taller && (c.taller.at === undefined || c.taller.at === width)) {
					const t = c.taller;
					const [box, than] = await page.evaluate(
						(q: { box: string; than: string }) =>
							[q.box, q.than].map((s) => document.querySelector(s)!.getBoundingClientRect().height),
						t
					);
					expect(box, `${t.says} at ${width}x${height}, so the case is made`).toBeGreaterThan(
						than * t.by
					);
				}
				if (c.widened) {
					expect(
						await widened(page, c.widened),
						`${c.widened} is drawn wider at ${width}x${height}, so the case is made`
					).toBeCloseTo(WIDER_EM, 3);
				}
				expect(await moved(page, c.pinned?.(width)), `at ${width}x${height}`).toEqual([]);
				if (title !== null) {
					expect(await titleTop(page), `the title at ${width}x${height}`).toBe(
						title + (c.pinned?.(width).title ?? 0)
					);
				}
				expect(await searchBox(page), `the search field at ${width}x${height}`).toEqual(search);
				if (before) expect(await frame(page), `at ${width}x${height}`).toEqual(before);
			}
			// The case is made: the page asked the second stage's reads
			// at least once and was walked between the two.
			if (c.then) expect(betweens, 'walked between the two answers').toBeGreaterThan(0);
		} finally {
			await stopApp(app);
		}
	});
}
