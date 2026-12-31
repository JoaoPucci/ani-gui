/**
 * Acceptance coverage for the home Continue Watching strip — the
 * user-visible flow PR #50 reshaped.
 *
 * AGENTS.md §2 requires acceptance coverage when a user-visible
 * flow changes; this suite covers the four states the Continue
 * card transitions through:
 *
 *   1. Loading (pre-onRowReady)        → non-interactive, no /search
 *   2. Match resolved, count cached    → button, badge shows last+1
 *   3. Match resolved, at the cap      → button, badge shows last (replay)
 *   4. Match unresolvable              → /search fallback link
 *
 * The backend's IPC endpoints (history, watched-at, settings, kitsu
 * detail/episodes, availability, play) are stubbed via `page.route()`
 * so the assertions don't depend on Kitsu/the provider reachability.
 *
 * The resolveKitsuMatch path takes the `allmanga-kitsu-map` short-
 * circuit (step 0 in match.ts) — stubbing that endpoint plus the
 * kitsu-anime-detail it points to is enough to drive a deterministic
 * match. Live `kitsuSearch` is stubbed for the orphan case only.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	appInfo,
	atCapHistory,
	continueHistory,
	continueKitsuEpisode6,
	continueKitsuMatch,
	defaultSettings,
	emptyHistory,
	orphanHistory,
	topRated,
	trending
} from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(
			`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`
		);
	}
});

interface StubOptions {
	history: typeof continueHistory | typeof emptyHistory;
	/** Resolves the provider show id to a kitsu id (the short-circuit
	 *  path in match.ts step 0). `null` forces the loader to fall
	 *  through to title-match / kitsuSearch — the orphan case. */
	allmangaKitsuMap?: string | null;
	/** Override the episode's canonical title. A long one wraps at the
	 *  card width, which is the case the card-height assertion needs
	 *  and a short title cannot exercise. Explicit `null` means Kitsu
	 *  knows the episode but carries no title for it — the branch that
	 *  falls back to "Episode N", or to nothing at all on a movie. */
	episodeTitle?: string | null;
	/** Never answer the Kitsu detail lookup, so the row's match stays
	 *  `undefined` — exactly the condition the loading branch renders
	 *  on. The placeholder is then a stable state rather than a
	 *  transient one. Hanging the availability probe instead does NOT
	 *  work: the row resolves without waiting for it. */
	matchHang?: boolean;
	/** Answer the Kitsu detail lookup only once this settles: the
	 *  row's match stays `undefined`, and the row loading, until the
	 *  test lets it go. */
	matchHeld?: Promise<void>;
	/** Serve the show as a movie. Combined with `episodeTitle: null`
	 *  this is the only variant whose body has no episode line. */
	singleVideo?: boolean;
	/** Hook fired for every play request the renderer sends — the
	 *  stream and the POST alike — so a test can tell which episode a
	 *  click asked for. Background warms come through here too: the
	 *  player warms the next episode as soon as it opens. A warm is
	 *  marked on the wire (`prefetch=1` on the stream, `prefetch: true`
	 *  in the POST body), and the recorded body keeps that mark, so a
	 *  test can pick out the request a click caused. */
	onPlay?: (body: unknown) => void;
	/** Per-request hook for /api/play/stream. Return 'hang' to leave
	 *  that request pending forever (only the renderer's own abort
	 *  releases it) — the takeover test uses this to pin a background
	 *  prefetch in its in-flight state. Anything else falls through
	 *  to the normal instant `done` answer.
	 *
	 *  Must be wired through here rather than a per-test
	 *  `page.route()`: registering ANY additional route after this
	 *  harness's handler stops EventSource (SSE) requests from being
	 *  intercepted at all in this Electron/Playwright combination —
	 *  fetches keep routing, the SSEs silently hit the real backend. */
	onPlayStream?: (url: URL) => 'hang' | undefined;
	/** Make the play stream answer with the backend's typed
	 *  rate-limit envelope (the provider's in-band "Too many requests,
	 *  please try again in N seconds" → kind: 'rate_limited' +
	 *  retry_after_secs) instead of a done event. */
	playRateLimited?: boolean;
}

async function launchAppWithContinueStubsOnce(
	opts: StubOptions,
	onLaunch: (app: ElectronApplication) => void
) {
	const tmp = path.join(os.tmpdir(), `ani-gui-continue-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
	const cleanEnv = {
		...process.env,
		XDG_STATE_HOME: path.join(tmp, 'state'),
		XDG_CONFIG_HOME: path.join(tmp, 'config'),
		XDG_CACHE_HOME: path.join(tmp, 'cache'),
		XDG_DATA_HOME: path.join(tmp, 'data'),
		// Nobody is here to read a dialog: a boot that fails must end
		// the process at once, which is what the cold-launch retry
		// below relies on. See lib/boot-failure.cjs.
		ANI_GUI_UNATTENDED: '1'
	};

	const app = await launchPackagedApp(cleanEnv, { profile: tmp });
	onLaunch(app);
	const context = app.context();
	const page = await appWindow(app);

	const watchedAt: Record<string, number> = {};
	for (const h of opts.history) watchedAt[h.id] = 1_700_000_000;

	// Single consolidated route handler registered on the PAGE (not
	// the context). page.route() applies to the specific page from the
	// moment it's registered onward; the bounce below then forces a
	// fresh navigation whose fetches all flow through this handler.
	// Earlier attempts to register on context.route before appWindow
	// raced the renderer's initial onMount fetch batch (CI runs
	// 26891889692, 26892237750, 26893103223 — test #4 screenshot
	// consistently showed real-Kitsu content despite the bounce).
	// Registering AFTER appWindow on the page means there's no
	// pre-page window where the route can be missed.
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});

		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		// The hero's pick is the backend's own, made from the stubbed list.
		if (p === '/api/home/hero') return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j(topRated);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j(opts.history);
		if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
		if (p === '/api/watched-at') return j(watchedAt);

		if (p.startsWith('/api/allmanga-kitsu-map/')) {
			if (opts.allmangaKitsuMap !== null && p.includes(continueHistory[0].id)) {
				return j(opts.allmangaKitsuMap ?? continueKitsuMatch.id);
			}
			return j(null);
		}
		if (p.startsWith('/api/kitsu/anime/')) {
			// Never answered: the request stays pending for the life of
			// the app, so the row never leaves its loading state.
			if (opts.matchHang) return;
			if (opts.matchHeld) await opts.matchHeld;
			return j(
				opts.singleVideo
					? { ...continueKitsuMatch, subtype: 'movie', episode_count: 1 }
					: continueKitsuMatch
			);
		}
		if (p.startsWith('/api/kitsu/episodes/'))
			return j([
				opts.episodeTitle === undefined
					? continueKitsuEpisode6
					: { ...continueKitsuEpisode6, canonical_title: opts.episodeTitle }
			]);
		if (p.startsWith('/api/title-match')) return j(null);
		if (p === '/api/kitsu/search') return j([]);

		if (p === '/api/availability') {
			return j({
				available: true,
				episode_count: opts.singleVideo ? 1 : continueKitsuMatch.episode_count,
				extra_episodes: []
			});
		}

		if (p === '/api/play/stream') {
			const body = {
				title: u.searchParams.get('title'),
				episode: u.searchParams.get('episode'),
				mode: u.searchParams.get('mode'),
				prefetch: u.searchParams.get('prefetch')
			};
			opts.onPlay?.(body);
			if (opts.onPlayStream?.(u) === 'hang') return;
			if (opts.playRateLimited) {
				// Same envelope ani_error_payload serializes for
				// AniError::RateLimited — the renderer's SSE error
				// listener rejects with this parsed object.
				return answer(r, {
					status: 200,
					contentType: 'text/event-stream',
					body: `event: error\ndata: ${JSON.stringify({
						kind: 'rate_limited',
						key: 'error.network.rate_limited',
						retry_after_secs: 9
					})}\n\n`
				});
			}
			return answer(r, {
				status: 200,
				contentType: 'text/event-stream',
				body: `event: done\ndata: ${JSON.stringify({
					session_id: 'test-session',
					upstream_url: 'about:blank',
					referer: '',
					subtitle_url: null,
					episode: Number(body.episode),
					media_kind: 'Hls'
				})}\n\n`
			});
		}
		if (p === '/api/play') {
			const body = JSON.parse(r.request().postData() ?? '{}');
			opts.onPlay?.(body);
			return j({
				session_id: 'test-session',
				upstream_url: 'about:blank',
				referer: '',
				subtitle_url: null,
				episode: body.episode,
				media_kind: 'Hls'
			});
		}

		// The backend answers skip times with a list, empty when it knows
		// none; the page reads it as one once the length is known.
		if (p.startsWith('/api/aniskip/')) return j([]);

		// Default: empty 200 so unknown probes don't blow up under Xvfb
		// (the test cares about the home-strip surfaces; everything else
		// just needs to not error out).
		return j(null);
	});

	// Bounce through about:blank to force a full SvelteKit remount.
	// goto() to the same URL is a SPA no-op (SvelteKit treats it as
	// client-side navigation, onMount doesn't re-run, the racing
	// initial-load state persists). about:blank drops the runtime
	// entirely; the goto back to the home URL fires a fresh mount,
	// and every /api/* it issues now flows through page.route()
	// because the handler was registered before the bounce.
	//
	// On a slow cold launch the bounce can land before the first page
	// finishes loading. Electron then rejects the app's own loadURL
	// with ERR_ABORTED, which the app logs and survives (see
	// lib/startup.cjs); the window and this page stay alive.
	//
	// The settle wait is bounded: a config whose route never answers
	// (`matchHang`, or `matchHeld` until the test releases it, after
	// the launch returns) keeps a request in flight whenever the first
	// load's fetches reach the handler, so networkidle never arrives and an
	// unbounded wait spends Playwright's full 30 s navigation timeout
	// before the bounce. Settling normally takes one to two seconds.
	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page, context };
}

async function launchAppWithContinueStubs(opts: StubOptions) {
	// A cold launch can lose its first window underneath the bounce —
	// the closed-target flake — before any assertion runs. The harness
	// relaunches once, closing the dead app in between; every other
	// failure propagates untouched. See lib/cold-launch.cjs.
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchAppWithContinueStubsOnce(opts, (app) => {
				pending = app;
			});
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				// Stop what is left of the dead app: its own process group,
				// nothing else (lib/own-group.cjs).
				if (dead) {
					await stopDeadApp(dead);
				}
			}
		}
	);
}

async function waitForStripVisible(page: Page) {
	await expect(page.getByText(/top rated/i).first()).toBeVisible({ timeout: 15_000 });
}

test('Continue card shows last+1 and clicking it plays that episode', async () => {
	const plays: Record<string, unknown>[] = [];
	// The click's play is the request that is not a warm. The player
	// warms the next episode the moment it opens, so episode 7 follows
	// the click on the wire — and whether it lands before or after a
	// read of "the latest request" is a race this test must not run.
	const clicked = () => plays.filter((p) => p.prefetch !== '1' && p.prefetch !== true);
	const { app, page } = await launchAppWithContinueStubs({
		history: continueHistory,
		onPlay: (body) => {
			plays.push(body as Record<string, unknown>);
		}
	});
	try {
		await waitForStripVisible(page);

		const strip = page.getByRole('region', { name: /continue watching/i });
		await expect(strip).toBeVisible({ timeout: 10_000 });

		// Card transitions to its resumable button form via onRowReady.
		const card = strip.getByRole('button').first();
		await expect(card).toBeVisible({ timeout: 10_000 });

		// last_watched=5, cap=12 → the backend's steps answer 6. Badge surfaces
		// the episode the click would actually play.
		await expect(card).toContainText('6');

		await card.click();
		await expect.poll(() => clicked().length, { timeout: 10_000 }).toBeGreaterThan(0);
		const [playArgs] = clicked();
		expect(playArgs.episode).toBe('6');
		// The same request carries the show and the audio the card
		// resolved.
		expect(playArgs.title).toBe(continueKitsuMatch.canonical_title);
		expect(playArgs.mode).toBe('sub');
	} finally {
		await stopApp(app);
	}
});

test('Rate-limited play surfaces the busy-source copy with the advertised wait', async () => {
	// The backend types the provider's in-band throttle answer ("Too many
	// requests, please try again in N seconds") and forwards
	// retry_after_secs; the user-visible contract is that a click
	// during the window names the wait instead of the generic
	// "couldn't start" shrug.
	const { app, page } = await launchAppWithContinueStubs({
		history: continueHistory,
		playRateLimited: true
	});
	try {
		await waitForStripVisible(page);

		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.getByRole('button').first();
		await expect(card).toBeVisible({ timeout: 10_000 });
		// Wait for the resumable form (episode badge) — before
		// onRowReady lands the tile renders as a non-interactive
		// loading card and a click would wait on actionability forever.
		await expect(card).toContainText('6', { timeout: 10_000 });
		await card.click();

		await expect(page.getByText(/busy right now/i)).toBeVisible({ timeout: 10_000 });
		// The wait is written with the unit's abbreviation, which reads
		// right for any number in every locale.
		await expect(page.getByText(/about 9 s\b/i)).toBeVisible();
	} finally {
		await stopApp(app);
	}
});

test('Continue card at the announced cap shows the same episode (replay)', async () => {
	const { app, page } = await launchAppWithContinueStubs({ history: atCapHistory });
	try {
		await waitForStripVisible(page);

		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.getByRole('button').first();
		await expect(card).toBeVisible({ timeout: 10_000 });

		// last_watched=12, cap=12 → the backend's steps answer 12 (replay)
		// so the card surfaces ep 12 in its badge — not 13, which the
		// stream wouldn't have anyway.
		await expect(card).toContainText('12');
	} finally {
		await stopApp(app);
	}
});

test('Continue row whose match is unresolvable renders as a /search fallback link', async () => {
	const { app, page } = await launchAppWithContinueStubs({
		history: orphanHistory,
		allmangaKitsuMap: null
	});
	try {
		await waitForStripVisible(page);

		const strip = page.getByRole('region', { name: /continue watching/i });
		const fallback = strip.getByRole('link').first();
		await expect(fallback).toBeVisible({ timeout: 10_000 });
		await expect(fallback).toHaveAttribute('href', /\/search/);
	} finally {
		await stopApp(app);
	}
});

test('Episode click takes over a started background prefetch instead of waiting behind it', async () => {
	// The play-cache's click bypass: a detail-page mount warms the
	// hero Play target in the background (prefetch=1 on the wire —
	// with resolution caching off, the default, that single warm is
	// the whole fan-out); a click on that episode must NOT wait
	// behind the request — it aborts the shared background fire and
	// issues its own interactive replacement. Acceptance shape: the
	// episode-1 background stream hangs open, the click still
	// resolves promptly via a fresh request without the prefetch
	// flag, and episode 1 sees exactly two stream requests — the
	// takeover pair, no duplicate traffic.
	const streamUrls: string[] = [];
	const ep1 = (prefetch: boolean) =>
		streamUrls
			.map((s) => new URL(s))
			.filter(
				(u) =>
					u.searchParams.get('episode') === '1' &&
					(u.searchParams.get('prefetch') === '1') === prefetch
			).length;
	const { app, page } = await launchAppWithContinueStubs({
		history: continueHistory,
		onPlayStream: (u) => {
			streamUrls.push(u.toString());
			// Pin the episode-1 warm in flight — the takeover target.
			// Only the renderer's own abort releases it; if the click
			// waited behind it, the test would time out instead of
			// navigating.
			if (u.searchParams.get('episode') === '1' && u.searchParams.get('prefetch') === '1') {
				return 'hang';
			}
			return undefined;
		}
	});
	try {
		await waitForStripVisible(page);

		// Into the detail page via the first poster card (top-rated
		// strip — the trending fixtures all feed the hero rotation, so
		// they never render as strip cards).
		const card = page.locator('a.poster-card').first();
		await expect(card).toBeVisible({ timeout: 10_000 });
		await card.click();

		// The mount-time warm fires for the hero target once airing +
		// availability settle. Waiting for the episode-1 prefetch on
		// the wire ALSO guarantees its fire has started — the
		// precondition for the click bypass (a queued-not-started
		// entry takes the promote path instead).
		await expect.poll(() => ep1(true), { timeout: 15_000 }).toBe(1);

		// Click the episode the hung warm is holding.
		const tile = page.locator('li[data-ep-num="1"] button.ep-tile');
		await expect(tile).toBeVisible({ timeout: 10_000 });
		await tile.click();

		// Takeover: one fresh interactive request replaces the hung
		// background one — same episode, no prefetch flag, exactly one.
		await expect.poll(() => ep1(false), { timeout: 10_000 }).toBe(1);
		expect(ep1(true)).toBe(1);

		// ...and it, not the hung warm, delivers the session — the app
		// reaches the player page instead of spinning on the overlay.
		await page.waitForURL(/\/play\//, { timeout: 10_000 });
	} finally {
		await stopApp(app);
	}
});

test('Continue card whose show is still being matched is not a /search link', async () => {
	// Until the row's Kitsu match lands, historyMatches[entry.id] is
	// undefined, and the prior code fell into the /search fallback
	// branch, so a click in that window navigated to search even when
	// the match was one answer away. The fix renders the row as a
	// non-interactive loading card while its match is pending
	// (card-state.ts). Assertion: while the match is held, the row is
	// that loading card and no /search link is inside the Continue
	// strip; once it lands, the card is a button.
	let release = () => {};
	const held = new Promise<void>((resolve) => {
		release = resolve;
	});
	const { app, page } = await launchAppWithContinueStubs({
		history: continueHistory,
		// The Kitsu detail lookup waits for release() below, so the
		// match stays pending until the assertions inside it are done.
		matchHeld: held
	});
	try {
		await waitForStripVisible(page);

		const strip = page.getByRole('region', { name: /continue watching/i });
		await expect(strip).toBeVisible({ timeout: 10_000 });
		// While the match is pending the row should not be a search
		// link — that's the regression this guards. The loading card on
		// screen is the sign the row has rendered its pending state; the
		// match cannot land before release().
		await expect(strip.locator('.resume-card-loading')).toBeVisible({ timeout: 10_000 });
		await expect(strip.locator('a[href*="/search"]')).toHaveCount(0);
		release();

		// Once the match lands the card flips to its button form. The
		// card itself: while it loads, the region's first button is its
		// delete chip, which Playwright counts visible at opacity 0.
		const card = strip.locator('button.resume-card').first();
		await expect(card).toBeVisible({ timeout: 10_000 });
	} finally {
		release();
		await stopApp(app);
	}
});

/** Height of the single Continue card this stub config produces.
 *  One app launch per call: each state being compared is STABLE
 *  under its own config, which is what makes the comparison
 *  trustworthy. Catching them as a live transition inside one launch
 *  means racing the probe, and that race is not symmetric — once the
 *  app is warm the probe wins, the placeholder is never on screen,
 *  and the measurement silently becomes resolved-vs-resolved. */
async function continueCardHeight(opts: StubOptions, selector: string): Promise<number> {
	const { app, page } = await launchAppWithContinueStubs(opts);
	try {
		await waitForStripVisible(page);
		const strip = page.getByRole('region', { name: /continue watching/i });
		await expect(strip).toBeVisible({ timeout: 10_000 });
		// Class locators, not roles: the strip also holds each card's
		// delete chip, so `getByRole('button')` picks up a 33px chip and
		// compares it against a card. (The row's Clear history action
		// sits in the row's header, outside this region.)
		const card = strip.locator(selector).first();
		await expect(card).toBeVisible({ timeout: 10_000 });
		return (await card.boundingBox())?.height ?? 0;
	} finally {
		await stopApp(app);
	}
}

test('every Continue card is the same height, whatever its probe returns', async () => {
	// The rail resolves row by row, so a card that changes size when
	// its probe lands makes the row settle in visible steps.
	//
	// Stated as "all four shapes are one height" rather than "before
	// equals after". Same claim, but measurable without timing, and it
	// also catches a rail that is ragged with nothing loading at all.
	// The four are every shape the card has: the placeholder, and the
	// three terminal bodies — a title that wraps to the clamp, a title
	// that fits on one line, and a movie with no episode line.
	//
	// Measured rather than counted: the acceptance tier can compare
	// structure but has no layout engine, and the failure here is
	// purely a height. Four Electron launches, hence the timeout.
	test.setTimeout(180_000);
	const LONG = 'The Long Awaited Reunion Beneath the Sakura Tree at the Edge of the World';

	const placeholder = await continueCardHeight(
		{ history: continueHistory, matchHang: true },
		'.resume-card-loading'
	);
	expect(placeholder).toBeGreaterThan(0);

	const wrappingTitle = await continueCardHeight(
		{ history: continueHistory, episodeTitle: LONG },
		'button.resume-card'
	);
	const shortTitle = await continueCardHeight(
		{ history: continueHistory, episodeTitle: 'Six' },
		'button.resume-card'
	);
	// A movie whose episode carries no canonical title renders neither
	// the episode title nor the "Episode N" fallback.
	const movieNoTitle = await continueCardHeight(
		{ history: continueHistory, singleVideo: true, episodeTitle: null },
		'button.resume-card'
	);

	const heights = [placeholder, wrappingTitle, shortTitle, movieNoTitle];
	// Sub-pixel rounding is fine; a line of text is not.
	expect(
		Math.max(...heights) - Math.min(...heights),
		`placeholder=${placeholder} wrapping=${wrappingTitle} short=${shortTitle} movie=${movieNoTitle}`
	).toBeLessThan(2);
});
