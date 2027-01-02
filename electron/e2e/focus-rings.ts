/**
 * A keyboard focus ring is drawn once, around what the control looks
 * like, and whole.
 *
 * Every focusable control gets the app's ring on `:focus-visible`
 * (frontend/src/lib/design/tokens.css): two box shadows around the
 * element's own box. Some controls drew theirs wrong:
 *
 *   - The window's minimize, maximize and close buttons. Each is the
 *     topbar's full height, so the corner stays easy to hit, and shows
 *     its hover and focus as a square chip in the middle. The chip got
 *     its ring, and the button kept the app's ring as well: a tall
 *     rectangle around the whole click target, its top edge cut off by
 *     the top of the window.
 *   - The app's mark at the top of the rail, a link home. It drew an
 *     outline as a wide pill around the mark and its name, on top of
 *     the app's ring, and the window's edge cut the pill's side off.
 *   - The rail's links and its version link span the rail from the
 *     window's edge, so the window cut their rings' side off too.
 *   - The buttons of a segmented control (Sub/Dub, the settings'
 *     choices) sit inside a rounded track that clips what overflows
 *     it, and it cut their rings.
 *   - A control the keyboard scrolled into view stopped flush with the
 *     window's bottom edge, its ring past it; going back with
 *     Shift+Tab, one stopped under the sticky topbar, hidden.
 *   - A show's card drew the app's ring around the whole card and a
 *     second ring around its poster, and a card the keyboard scrolled
 *     into a row stopped flush with the row's edge, which cut its ring.
 *
 * Layout is the subject, so this runs in the packaged app's Chromium.
 * The keyboard moves focus through every stop on Home, a show's page,
 * Settings and a search's results, forward with Tab and back with
 * Shift+Tab: at the smallest window the app allows and at a common
 * desktop size, then maximized, at the window's own size. Home's row of
 * top-rated shows is long enough to scroll. At every stop the focused
 * control's rings are read from computed styles:
 *
 *   - no ring leaves the window or is cut by a box that clips what
 *     overflows it; for a control that scrolls with the page, the window
 *     starts under the sticky topbar. A ring drawn inside a control's box
 *     is taken as whole when the box is;
 *   - one ring is drawn: on the control, on its `::before` chip, or on
 *     one element inside it (a card's poster), never on two of them, and
 *     never as an outline and a ring shadow together;
 *   - a ring drawn inside a box shows against the box's fill, by its
 *     outermost band or, where the fill is that band's colour, by the
 *     gap band that holds it off the fill; and the active rail link's
 *     rule does not cover it;
 *   - the controls this change is about each draw a ring, and each page
 *     reaches the ones it has;
 *   - the rail's mark rings the way the rail's links do, with as much
 *     room above the mark as below its name;
 *   - no element inside the control that shows draws a ring beside the
 *     control's own, nor two of them draw one, read from their computed
 *     style whatever rule draws it: a hover style that rings a card's
 *     poster with an outline or a spread shadow counts, as does a
 *     keyline a poster in a stack draws that way. An edge drawn as a
 *     border or an inset shadow is the element's own and does not count,
 *     nor does a ring on another control inside it (a row's cards) or on
 *     a dot no more than 16px across (a scrubber's thumb);
 *   - a ring drawn around its own box (an outline, or a spread shadow)
 *     shows against what it is drawn on at 3:1 (WCAG 1.4.11), its outer
 *     band measured. What it is drawn on is the backgrounds of the
 *     elements it sits in, composited; where one of them holds a video
 *     that shows under it, over a black frame and over a white one. A
 *     sibling's fill under the ring, an image, and a background image
 *     are not modelled (a ring over a background image is not
 *     measured). An inset ring, a chip's and a ring on an element inside
 *     or beside the control are held to the looser test above;
 *   - a ring drawn around its own box is not in the show's colour. A
 *     show's page and the player set `--accent` to the show's colour
 *     for what sits on them, and the app's ring keeps its own: the
 *     ring's outer band is compared with `--accent` as the control sees
 *     it, wherever that differs from the root's. The player's skip
 *     button and the buttons of its guess note drew theirs in the
 *     show's colour, and are held to the ring's own colour exactly
 *     (`--accent-ink`, which the tokens draw it in). An inset ring,
 *     a chip's and a ring on an element inside or beside the control
 *     are not compared;
 *   - every ring is the app's, wherever it is drawn: on the control,
 *     inside its box, on its chip, or on an element inside, beside or
 *     around it. The band that marks it (an outline's colour, else the
 *     outermost hard-edged shadow's, else the inset shadow's at the
 *     box's edge) is `--accent-ink` as the root gives it, solid. Rings
 *     in the brand's orange, a toast's own colour, the show's, bone or
 *     a see-through blue fail here. A blurred glow is not a ring and is
 *     not compared, but for the episode field's pill, below. A ring's
 *     inner band is not compared, nor an edge drawn as a border.
 *
 * The episode field's pill, on a show's page and under the player, is
 * read at rest, with the field focused and with its Go button focused:
 * its border is as it rests or the ring's colour, every shadow it
 * draws (a glow too) is one of the ring's two bands, and with the field
 * focused it carries the ring. Both pages set a show's colour that is
 * neither the app's nor the ring's, or the reads could not tell.
 *
 * Where a walk says so, nothing painted after the control covers its
 * own ring: the ring is drawn once more in magenta, the window is
 * pictured around it, and along the middle of its outermost band, its
 * straight runs and its rounded corners, magenta must show. Under the
 * mouse that is checked with the mouse on the control, and on what lies
 * below it and to its right, so a hovered row beside it is seen. Hidden
 * first, as drawn over it by design: what the control holds, a smaller
 * control laid on its box with at least half of itself inside it (a
 * card's delete chip, a row's arrow) and what floats over the page (a
 * fixed toast). An element that does not hide with `visibility` is not
 * hidden. A ring on a chip or on an element inside the control is not
 * looked at, and a control drawn see-through enough that its magenta
 * ring is too faint reads as covered.
 *
 * A ring is an outline or a hard-edged shadow (a spread, no blur); a
 * soft shadow, a card's resting elevation, is not one. A ring on an
 * element inside the control is one a style rule draws there through a
 * `:focus-visible` in its selector, found through the page's style
 * sheets and the element's `matches`. A ring the control's focus draws
 * beside it or on an element hugging it (no edge more than 64px past
 * the control's), through `:focus-visible` or `:focus-within`, counts as
 * its ring; one on a larger element around it counts as a second ring
 * beside the control's own, and as its ring only when the control is
 * hidden. A control is hidden when it is transparent or has no more than
 * a pixel's box (a visually hidden submit button); a ring on a hidden
 * control does not count. A ring beside or around the control must show
 * against what it is drawn on.
 *
 * More tests walk what shows only in some states, at the desktop
 * size: Home with a guessed Continue Watching card, a pinned sign-in
 * toast and the update badge; the card's link dialog; a show's page
 * with a download in flight, which shows the download bar; the
 * player's page with the skip button up and the note on a guessed
 * session; a show's page with its watch-order strip (its tiles, the
 * line for the entry being watched and the franchise link) and the
 * franchise page it links to (its rows and its play button); the
 * player at the end of a show's last episode, with the Up next card
 * naming what follows it in each of its forms (one entry, a fork of
 * two, one not aired, the franchise page at a chain's end, with blank
 * frames and with posters); Home with a Continue Watching card that
 * moved on from a finale to the entry after it; the update dialog,
 * opened from the badge, and the download dialog's fields, one of
 * them marked wrong; the About
 * and Account pages; the overlay of a resume that failed on a guessed
 * card (its pick and its dismiss) and of a play that failed on a
 * show's page; the player's page with a stream that failed, which
 * shows its one action; and a search narrowed to a type, which shows
 * the button that loads the next page. Each requires the walk to reach
 * those controls.
 *
 * Not reached: the link out an overlay shows beside its dismiss (to a
 * download page, when ffmpeg or Syncplay is missing), which needs a
 * machine without them. The lint over the styles
 * (frontend/tests/lint/focus-ring.test.ts) is what holds a control no
 * walk reaches.
 *
 * A forced-colours theme (a Windows contrast theme) drops every box
 * shadow, so there a ring must be an outline. With the theme emulated,
 * one test walks Home, a show's page (also with an episode typed),
 * Settings and Search at the desktop size, and the state tests walk their screens again: every
 * stop must show an outline the eye can see (its own or its chip's on
 * a visible control, or one its focus draws on an element inside,
 * beside or hugging it), whole (but for an outline drawn inside it),
 * and the window buttons only on their chip. The
 * smallest and the maximized windows are not walked in that theme.
 *
 * Home's hero with nothing to feature and with trending unanswered is
 * walked too, forward only, at the desktop size, under the mouse and in
 * forced colours; the skip button's player test types a number so the
 * episode field's Go button is reached.
 *
 * What it does not reach: the Diagnostics page, and the menus, dialogs and
 * popovers other than the link dialog, the download list and the
 * dialogs named above. The launch splash's two buttons are a page of
 * their own: e2e/splash-stuck.spec.ts reads their ring. A ring on an
 * element
 * beside the control that is much larger than it is not seen.
 * Of what clips, it models an ancestor's overflow and the window, not an
 * ancestor's rounded corners, clip-path or mask. Where the window cannot
 * be maximized (CI's Xvfb has no window manager), the maximized pass is
 * noted on the test and not walked. It walks with reduced motion on, so
 * a row glides to a card only on the path it does not take.
 *
 * Where a ring lies is computed from its outline and its shadows'
 * spread around the element's box, and a `::before` chip's box from its
 * size, centred on its control as the window buttons place it: a
 * pseudo-element has no box a script can read. Every API request is
 * stubbed, but for the player tests' play and stream, which run on the
 * backend's replay of a seeded row (see real-play.ts), and the hand-off
 * walk's rail, which the backend decides from what Home sends it. The
 * strip's, the franchise page's and the Up next card's answers are the
 * backend's recorded ones for the acceptance scenarios
 * (tests/fixtures/watch-order/scenarios); the hand-off's is written
 * in the test.
 *
 * A ring on an element inside a control is placed and held whole only
 * when a rule draws it there under `:focus-visible`: one drawn through
 * `:focus-within`, or by a rule that changes only an outline's colour,
 * width or offset, is counted as a second ring but not placed. A ring
 * on a pseudo-element inside the control is not seen.
 *
 * Under the mouse: at the desktop size, the forward walks of the four
 * pages (and of the show's page with an episode typed), of the hero's
 * empty and failed states, of the player, of the watch-order strip, of
 * the franchise page (and of its retry button), of the Up next card, of
 * Home with Continue Watching and of Home with a hand-off card rest the
 * mouse on every stop that shows, and a hover style must neither
 * replace its ring nor add a second, on the control or inside it; the
 * read must find the control under the mouse. Whether a lifted, hovered
 * control's ring stays whole is not checked, and the other state tests
 * (the link dialog, the download bar and list, the update and download
 * dialogs, About, Account, the overlays, the player's error and the
 * search page's buttons) do not rest the mouse, nor look for anything
 * covering a ring.
 * Nothing may cover a ring on the forward walks of those pages (the
 * show's page with an episode typed among them) at the desktop size,
 * and on both walks of the strip, the franchise page,
 * the Up next card, Continue Watching and the hand-off card; not on the
 * hero's, the player's or the retry button's.
 *
 * The strip, the franchise page and one of the Up next card's chain-end
 * walks answer every image with a real poster, so a poster stack is
 * walked with its posters loaded; the other chain-end walk keeps its
 * blank frames. The franchise page that could not be read is walked
 * too, and its retry button must look like the show page's outline
 * button (the Download button). The player's test also jumps to an
 * episode in its list and reads the jumped-to card, focused, while it
 * is highlighted.
 *
 * Every walk runs with motion reduced, so a ring an animation draws is
 * not seen by them. One is read with motion on: the highlight of the
 * episode jumped to, which pulses in the show's colour, on a show's
 * page and under the player. Focused while it is highlighted, the tile
 * or card runs no animation, draws no hard-edged band but the app's
 * and has the edge of an episode beside it; before it is focused, it
 * pulses. No other animation is read: the playing card's flag breathes
 * in the show's colour whether or not the card has focus.
 *
 * This module holds the walks and what they read; the tests that run
 * them are four spec files, named for what they walk:
 * app-pages-focus-rings.spec.ts (the four pages at every size, with
 * the video sources switched off and on, the episode field, About and
 * Account, and the forced-colours walk),
 * franchise-focus-rings.spec.ts (the watch-order strip and the
 * franchise page), home-focus-rings.spec.ts (Continue Watching with
 * its link dialog, the update and download dialogs, the download bar
 * and list, the hand-off card and the hero's states) and
 * player-focus-rings.spec.ts (the player, the Up next card, the failed
 * resume's and play's overlays, the player's error and the search
 * page's paging button). CI shards the suite by test count, whole files
 * in path order, so where a file falls depends on its name and on how
 * many tests come before it; as one file these walks took about eight
 * minutes of a single shard (docs/testing.md).
 */
import { type CDPSession, type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
	appInfo,
	continueHistory,
	continueKitsuEpisode6,
	continueKitsuMatch,
	defaultSettings,
	topRated,
	trending
} from './fixtures/kitsu';
import {
	appWindow,
	cardLinesAnswer,
	launchPackagedApp,
	stopApp,
	stopDeadApp
} from './launch';
import { expectSwitch, sourcesSwitch } from './flags-file';
import { playFromContinue, routeRealPlay, writeReplayConfig } from './real-play';
import { answer } from './stubs';
import { composite, contrastRatio, type Rgb } from '../../frontend/tests/lint/contrast';

/** Enough shows that a row of them overflows its strip at the widest
 *  size walked, so the keyboard scrolls the strip to reach its cards. */
export const manyTopRated = Array.from({ length: 14 }, (_, i) =>
	i === 0 ? topRated[0] : { ...topRated[0], id: `${topRated[0].id}${i}` }
);

async function launchOnce(onLaunch: (app: ElectronApplication) => void, on: boolean) {
	const tmp = path.join(os.tmpdir(), `ani-gui-focus-rings-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile: tmp, ...sourcesSwitch(tmp, on) }
	);
	onLaunch(app);
	const page = await appWindow(app);
	await expectSwitch(page, on);

	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify(body)
			});
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') {
			return r.request().method() === 'PUT' ? answer(r, { status: 204 }) : j(defaultSettings);
		}
		// The hero's pick is the backend's own, made from the stubbed list.
		if (p === '/api/home/hero') return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j(manyTopRated);
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p === '/api/history/card-lines') return j({});
		if (p === '/api/watched-at') return j({});
		if (p === '/api/availability/batch') {
			const { kitsu_ids } = r.request().postDataJSON() as {
				kitsu_ids: string[];
			};
			return j({
				cached: Object.fromEntries(kitsu_ids.map((id) => [id, true])),
				playable_episode_counts: {}
			});
		}
		if (p === '/api/availability/warm') return answer(r, { status: 202 });
		if (p === '/api/update-check') return answer(r, { status: 204 });
		if (p.startsWith('/api/kitsu/anime/')) return j(topRated[0]);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/download/default-dir') return j(null);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: 12, extra_episodes: [] });
		}
		if (p === '/api/kitsu/search') return j([]);
		if (p === '/api/kitsu/search/page') return j({ hits: manyTopRated, next_offset: null });
		if (p.startsWith('/api/play/stream')) return answer(r, { status: 503 });
		// With the switch on, Settings lists the sources the backend reads
		// from the scratch profile; nothing presses a check, so no site is
		// asked.
		if (p === '/api/sources') return r.continue();
		return j(null);
	});

	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

/** Launches the app with the video sources' rollout switch `on`, or
 *  off, the released app. */
export async function launch(on = false) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce((app) => {
				pending = app;
			}, on);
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

/** One DevTools session per page, kept open: an override lasts only as
 *  long as the session that set it. */
const sessions = new WeakMap<Page, CDPSession>();

/** Lays the page out at `width` × `height` (see home-pill-fit.spec.ts). */
export async function sizeViewport(page: Page, width: number, height: number) {
	let cdp = sessions.get(page);
	if (!cdp) {
		cdp = await page.context().newCDPSession(page);
		sessions.set(page, cdp);
	}
	await cdp.send('Emulation.setDeviceMetricsOverride', {
		width,
		height,
		deviceScaleFactor: 0,
		mobile: false
	});
	await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
}

/** Lays the page out at the window's own size again. */
export async function clearViewport(page: Page) {
	const cdp = sessions.get(page);
	if (cdp) await cdp.send('Emulation.clearDeviceMetricsOverride');
	await page.evaluate(
		() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
	);
}

interface Box {
	left: number;
	right: number;
	top: number;
	bottom: number;
}
type Kind = 'winctl' | 'brand' | 'nav' | 'rail-foot' | 'seg' | 'other';
interface Clip {
	name: string;
	box: Box;
}
export interface Stop {
	/** How the control reads in a failure message. */
	name: string;
	/** The control's own ring, or null when it draws none. */
	ring: Box | null;
	/** The ring its `::before` chip carries, or null. */
	chipRing: Box | null;
	/** Rings its focus draws on elements inside it (a card's poster),
	 *  each with what clips that element. */
	childRings: { name: string; ring: Box; clips: Clip[] }[];
	/** Whether it draws anything to show focus on its own box: an
	 *  outline, or a shadow, inset ones included. */
	drawn: boolean;
	/** Whether it draws both an outline and a ring shadow: two rings. */
	twice: boolean;
	/** Its own box: an inset ring is drawn inside it. */
	box: Box;
	/** For a ring drawn inside the box: how wide it is, and how far it
	 *  stands from the box's fill (0 to 765, summed over RGB). Its
	 *  outermost band is measured against the fill; where a second band
	 *  lies between the two, the lesser of that band's distance from the
	 *  outermost and from the fill is measured too, and the greater of
	 *  the two measures stands: a fill in the ring's own colour (the
	 *  chosen button of a segmented control, where the page's accent is
	 *  the app's) still shows the ring, held off it by the gap. What
	 *  lies outside the box, which the outermost band also borders, is
	 *  not read. */
	inset: { width: number; contrast: number } | null;
	/** The box of an absolutely placed `::before` rule (the active rail
	 *  link's), when there is one and no chip is centred on the control. */
	rule: Box | null;
	/** The room above and below what the control holds, inside its box. */
	room: { above: number; below: number } | null;
	/** Its own ring's look, to compare one control's with another's.
	 *  `outline` is the outline's style alone: its colour is the text's,
	 *  and differs between controls that draw no outline. */
	look: { outline: string; boxShadow: string; borderRadius: string };
	/** The boxes, the window's first, that clip what overflows them. */
	clips: Clip[];
	/** Which of the controls this change is about it is, if any. */
	kind: Kind;
	/** Whether an outline the eye can see marks it: its own or its
	 *  chip's, on a control that is itself visible, or one that its focus
	 *  draws on an element inside, beside or hugging it (a switch's
	 *  track). That
	 *  is the ring a forced-colours theme keeps, since it drops every box
	 *  shadow. */
	outlined: boolean;
	/** Whether the control itself shows: rendered, not transparent,
	 *  with more than a pixel's box. A ring on a hidden control is not
	 *  seen. */
	visible: boolean;
	/** Whether its focus draws a ring (an outline or a hard-edged shadow)
	 *  on a visible element beside it or hugging it: a switch's track, a
	 *  slider's frame. */
	relatedRinged: boolean;
	/** Those rings beside or around it, each with what clips that element
	 *  and how far its colour (its outline's, or its outermost hard
	 *  shadow's) is from what it is drawn on, 0 to 765 over RGB. */
	relatedRings: { name: string; ring: Box; clips: Clip[]; contrast: number }[];
	/** Rings its focus draws on a larger element around it, which do not
	 *  count as its ring but do count as a second one. */
	outerRings: string[];
	/** Where its own outline and its chip's outline lie, if it draws
	 *  them: what a forced-colours theme shows of its ring. */
	outlines: Box[];
	/** Rings (an outline, a spread shadow) drawn on elements inside it
	 *  that show, read from their computed style whatever rule draws
	 *  them: a hover style that rings a card's poster counts. Not those
	 *  of another control inside it, nor of a dot no more than 16px
	 *  across. */
	descendantRings: string[];
	/** Its own ring's outermost band, as RGBA bytes, and the colours it
	 *  is drawn on, as RGB: one, or, where a video shows through what it
	 *  sits on, two, over a black frame and over a white one. Null when it
	 *  draws no ring of its own, or it sits on a background image. */
	edge: { colour: number[]; grounds: number[][] } | null;
	/** `--accent` as RGB bytes, as the control sees it (a show's page
	 *  and the player set it to the show's colour) and as the root does
	 *  (the app's own), and the colour the tokens draw the app's ring in
	 *  (`--accent-ink` on the root, which no page sets). Null where one
	 *  of them is not set. */
	accents: { here: number[]; root: number[]; ring: number[] } | null;
	/** Every ring its focus shows, wherever it is drawn (on the control,
	 *  inside its box, on its chip, on an element inside, beside or
	 *  around it), each with the colour of the band that marks it, as
	 *  RGBA bytes: an outline's colour, else the outermost hard-edged
	 *  shadow's, else the inset shadow's that lies at the box's edge. */
	rings: { on: string; colour: number[] }[];
	/** The colour the tokens draw the app's ring in (`--accent-ink` on
	 *  the root, which no page sets), as RGB bytes; null if unset. */
	appRing: number[] | null;
	/** Whether the mouse is over it (`:hover`). */
	hovering: boolean;
	/** The selectors asked about that the control matches. */
	hits: string[];
}

/** The focused control's rings and what may clip them, read in one frame. */
function readStop(page: Page, selectors: readonly string[] = []): Promise<Stop | null> {
	return page.evaluate((selectors) => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return null;
		const px = (v: string) => Number.parseFloat(v) || 0;
		/** A computed box-shadow, one entry per shadow: its colour, the
		 *  four lengths, and whether it is inset. */
		const shadows = (cs: CSSStyleDeclaration) => {
			if (!cs.boxShadow || cs.boxShadow === 'none') return [];
			return cs.boxShadow.split(/,(?![^(]*\))/).map((shadow) => {
				const colour = shadow.match(/\b(rgba?|color|oklab|oklch|hsla?)\([^)]*\)/)?.[0] ?? '';
				const [x = 0, y = 0, blur = 0, spread = 0] = (
					shadow.replace(colour, '').match(/-?[\d.]+px/g) ?? []
				).map(px);
				return { colour, x, y, blur, spread, inset: /\binset\b/.test(shadow) };
			});
		};
		/** How far a computed style's outline and outer rings reach past
		 *  the box; null when it draws neither. A ring is a hard-edged
		 *  shadow: no blur, a spread. A soft shadow (a card's resting
		 *  elevation) is not one. */
		const reach = (cs: CSSStyleDeclaration): number | null => {
			let r: number | null = null;
			if (cs.outlineStyle !== 'none' && px(cs.outlineWidth) > 0) {
				r = Math.max(0, px(cs.outlineWidth) + px(cs.outlineOffset));
			}
			for (const s of shadows(cs)) {
				if (s.inset || s.blur > 0 || s.spread <= 0) continue;
				r = Math.max(r ?? 0, Math.max(Math.abs(s.x), Math.abs(s.y)) + s.spread);
			}
			return r;
		};
		const grow = (b: DOMRect | Box, by: number): Box => ({
			left: b.left - by,
			right: b.right + by,
			top: b.top - by,
			bottom: b.bottom + by
		});
		const topbar = document.querySelector('.topbar');
		/** What clips a ring drawn around `start`: the window (under the
		 *  sticky topbar for what scrolls with the page), then each box
		 *  above `start` that clips what overflows it. */
		const clipsFor = (start: HTMLElement): Clip[] => {
			let pinned = false;
			for (let a: HTMLElement | null = start; a; a = a.parentElement) {
				const position = getComputedStyle(a).position;
				if (position === 'fixed' || position === 'sticky') pinned = true;
			}
			const clips: Clip[] = [
				{
					name: pinned || !topbar ? 'the window' : 'the window, under the topbar',
					box: {
						left: 0,
						right: window.innerWidth,
						top: pinned || !topbar ? 0 : topbar.getBoundingClientRect().bottom,
						bottom: window.innerHeight
					}
				}
			];
			for (
				let a: HTMLElement | null = start.parentElement;
				a && a !== document.body;
				a = a.parentElement
			) {
				const s = getComputedStyle(a);
				if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
				const r = a.getBoundingClientRect();
				// The clip is the padding box: inside the borders.
				clips.push({
					name: `${a.tagName.toLowerCase()}.${[...a.classList].join('.')}`,
					box: {
						left: s.overflowX === 'visible' ? -Infinity : r.left + px(s.borderLeftWidth),
						right: s.overflowX === 'visible' ? Infinity : r.right - px(s.borderRightWidth),
						top: s.overflowY === 'visible' ? -Infinity : r.top + px(s.borderTopWidth),
						bottom: s.overflowY === 'visible' ? Infinity : r.bottom - px(s.borderBottomWidth)
					}
				});
			}
			return clips;
		};
		/** A colour as RGBA bytes, through a canvas, which reads every
		 *  colour syntax the computed style may give. */
		const ctx = document.createElement('canvas').getContext('2d', {
			willReadFrequently: true
		}) as CanvasRenderingContext2D;
		const rgba = (c: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = '#000';
			ctx.fillStyle = c;
			ctx.fillRect(0, 0, 1, 1);
			return [...ctx.getImageData(0, 0, 1, 1).data];
		};
		/** The colour an element is painted on, as RGB: its own background
		 *  and those behind it, composited until one is opaque. A
		 *  see-through fill is blended over what it sits on. */
		const ground = (start: HTMLElement) => {
			const layers: number[][] = [];
			for (let a: HTMLElement | null = start; a; a = a.parentElement) {
				const c = rgba(getComputedStyle(a).backgroundColor);
				if (c[3] > 0) layers.push(c);
				if (c[3] === 255) break;
			}
			let rgb = [0, 0, 0];
			for (const c of layers.reverse()) {
				const alpha = c[3] / 255;
				rgb = rgb.map((v, i) => c[i] * alpha + v * (1 - alpha));
			}
			return rgb;
		};

		const cs = getComputedStyle(el);
		const own = reach(cs);
		const rect = el.getBoundingClientRect();
		const outlined = cs.outlineStyle !== 'none' && px(cs.outlineWidth) > 0;
		const before = getComputedStyle(el, '::before');
		const hasBefore = before.content !== 'none';
		const chipReach = hasBefore ? reach(before) : null;
		let chipRing: Box | null = null;
		if (chipReach !== null) {
			const w = px(before.width);
			const h = px(before.height);
			const cx = (rect.left + rect.right) / 2;
			const cy = (rect.top + rect.bottom) / 2;
			chipRing = grow(
				{
					left: cx - w / 2,
					right: cx + w / 2,
					top: cy - h / 2,
					bottom: cy + h / 2
				},
				chipReach
			);
		}
		let rule: Box | null = null;
		if (hasBefore && chipReach === null && before.position === 'absolute') {
			const left = rect.left + px(cs.borderLeftWidth) + px(before.left);
			const top = rect.top + px(cs.borderTopWidth) + px(before.top);
			const w = px(before.width);
			const h = px(before.height);
			if (w > 0 && h > 0) rule = { left, right: left + w, top, bottom: top + h };
		}
		const insets = shadows(cs).filter((s) => s.inset && s.spread > 0);
		let inset: Stop['inset'] = null;
		if (insets.length > 0) {
			// From the box's edge inwards, as painted: the first listed
			// lies on top, so a later one shows only where it reaches
			// further in than every one before it.
			const seen: typeof insets = [];
			for (const s of insets) {
				if (seen.every((t) => s.spread > t.spread)) seen.push(s);
			}
			const bands = seen.map((s) => rgba(s.colour));
			const on = ground(el);
			const apart = (a: number[], b: number[]) =>
				[0, 1, 2].reduce((sum, i) => sum + Math.abs(a[i] - b[i]), 0);
			const direct = apart(bands[0], on);
			const gapped =
				bands.length > 1 ? Math.min(apart(bands[0], bands[1]), apart(bands[1], on)) : 0;
			inset = {
				width: Math.max(...insets.map((s) => s.spread)),
				contrast: Math.max(direct, gapped)
			};
		}

		// Rings the control's focus draws on other elements: a style rule
		// whose selector names `:focus-visible` or `:focus-within` and
		// that sets an outline or a shadow matches the element, which is
		// not itself focused, and the element draws a ring. A rule that
		// only moves or grows it (a scrubber's thumb) draws none. Inside
		// the control such a ring is a child ring; beside it or around it
		// (a switch's track, a search field's frame) it is a related one.
		const focusRules: CSSStyleRule[] = [];
		const collect = (rules: CSSRuleList) => {
			for (const r of rules) {
				if (
					r instanceof CSSStyleRule &&
					(r.selectorText.includes(':focus-visible') || r.selectorText.includes(':focus-within')) &&
					(r.style.boxShadow !== '' || r.style.outlineStyle !== '')
				) {
					focusRules.push(r);
				}
				if ('cssRules' in r && (r as CSSGroupingRule).cssRules) {
					collect((r as CSSGroupingRule).cssRules);
				}
			}
		};
		for (const sheet of document.styleSheets) {
			try {
				collect(sheet.cssRules);
			} catch {
				// A sheet from another origin cannot be read.
			}
		}
		const lined = (s: CSSStyleDeclaration) => s.outlineStyle !== 'none' && px(s.outlineWidth) > 0;
		/** The colour of the band that marks a ring a computed style
		 *  draws: its outline's, else its outermost hard-edged shadow's,
		 *  else that of the inset shadow at the box's edge (the first
		 *  listed, which is painted over the rest). Null when it draws
		 *  none of them. */
		const bandOf = (s: CSSStyleDeclaration): number[] | null => {
			if (lined(s)) return rgba(s.outlineColor);
			const all = shadows(s);
			const hard = all
				.filter((x) => !x.inset && x.blur === 0 && x.spread > 0)
				.sort((a, b) => a.spread - b.spread);
			if (hard.length > 0) return rgba(hard[hard.length - 1].colour);
			const insets = all.filter((x) => x.inset && x.spread > 0);
			return insets.length > 0 ? rgba(insets[0].colour) : null;
		};
		const rings: Stop['rings'] = [];
		const ringOn = (on: string, s: CSSStyleDeclaration) => {
			const colour = bandOf(s);
			if (colour) rings.push({ on, colour });
		};
		/** Whether an element shows at all: rendered, not transparent,
		 *  and with more than a pixel's box. A focused input a switch
		 *  hides is not, nor a visually hidden button. */
		const shows = (e: Element) => {
			const r = e.getBoundingClientRect();
			return (
				e.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
				r.width > 1 &&
				r.height > 1
			);
		};
		// Rings its focus draws beside it or around it: on an element
		// under its parent, or on an ancestor, that a `:focus-visible` or
		// `:focus-within` rule matches. Only an element hugging the
		// control counts (no edge more than 64px past the control's), so
		// a large container's focus ring is not taken for the control's.
		const box0 = el.getBoundingClientRect();
		const hugs = (r: DOMRect) =>
			r.left >= box0.left - 64 &&
			r.right <= box0.right + 64 &&
			r.top >= box0.top - 64 &&
			r.bottom <= box0.bottom + 64;
		let relatedOutlined = false;
		const relatedRings: Stop['relatedRings'] = [];
		const outerRings: string[] = [];
		const parent = el.parentElement;
		const ancestors: HTMLElement[] = [];
		for (let a = parent; a && a !== document.body; a = a.parentElement) ancestors.push(a);
		const near = [...ancestors, ...(parent?.querySelectorAll<HTMLElement>('*') ?? [])];
		for (const d of near) {
			if (d === el || el.contains(d)) continue;
			if (!focusRules.some((r) => d.matches(r.selectorText))) continue;
			if (!shows(d)) continue;
			const dr = d.getBoundingClientRect();
			const ds = getComputedStyle(d);
			const spread = shadows(ds).filter((s) => s.spread > 0 && s.blur === 0);
			if (!lined(ds) && spread.length === 0) continue;
			const label = `${d.tagName.toLowerCase()}.${[...d.classList].join('.')}`;
			if (!hugs(dr)) {
				if (d.contains(el)) {
					outerRings.push(label);
					ringOn(`${label}, around it`, ds);
				}
				continue;
			}
			ringOn(`${label}, beside it`, ds);
			if (lined(ds)) relatedOutlined = true;
			const by = reach(ds);
			const on = ground(d.parentElement ?? d);
			const edge = lined(ds)
				? rgba(ds.outlineColor)
				: spread.length > 0
					? rgba(spread[spread.length - 1].colour)
					: null;
			relatedRings.push({
				name: `${d.tagName.toLowerCase()}.${[...d.classList].join('.')}`,
				ring:
					by === null
						? { left: dr.left, right: dr.right, top: dr.top, bottom: dr.bottom }
						: grow(dr, by),
				clips: clipsFor(d),
				contrast: edge
					? on.reduce((sum, v, i) => sum + Math.abs(edge[i] - v) * (edge[3] / 255), 0)
					: 0
			});
		}
		const relatedRinged = relatedRings.length > 0;
		// An outline its focus draws inside it, on an element that shows.
		let childOutlined = false;
		for (const d of el.querySelectorAll<HTMLElement>('*')) {
			if (!focusRules.some((r) => d.matches(r.selectorText))) continue;
			if (lined(getComputedStyle(d)) && shows(d)) childOutlined = true;
		}
		const childRings: Stop['childRings'] = [];
		for (const d of el.querySelectorAll<HTMLElement>('*')) {
			if (!focusRules.some((r) => d.matches(r.selectorText))) continue;
			const by = reach(getComputedStyle(d));
			if (by === null) continue;
			ringOn(
				`${d.tagName.toLowerCase()}.${[...d.classList].join('.')}, inside it`,
				getComputedStyle(d)
			);
			childRings.push({
				name: `${d.tagName.toLowerCase()}.${[...d.classList].join('.')}`,
				ring: grow(d.getBoundingClientRect(), by),
				clips: clipsFor(d)
			});
		}
		// Rings on elements inside it, whatever rule draws them: one a
		// hover style draws on a card's poster is a second ring too. Not
		// those of another control inside it (a row's cards, each with its
		// own hover), nor the rim of a dot no more than 16px across (a
		// scrubber's thumb, a status light).
		const control = 'a[href], button, input, select, textarea, [tabindex]';
		const descendantRings: string[] = [];
		for (const d of el.querySelectorAll<HTMLElement>('*')) {
			if (d.closest(control) !== el) continue;
			const dr = d.getBoundingClientRect();
			if (dr.width <= 16 && dr.height <= 16) continue;
			if (!shows(d) || reach(getComputedStyle(d)) === null) continue;
			descendantRings.push(`${d.tagName.toLowerCase()}.${[...d.classList].join('.')}`);
		}

		/** The colours a ring around `start`'s children is drawn on: the
		 *  backgrounds behind it composited as `ground` does, over black.
		 *  Where an element is reached first that holds a video showing
		 *  under `start`, what shows through is the video, any frame of it,
		 *  so they are composited over a black frame and over a white one.
		 *  Null when one of them paints a background image, which is not
		 *  modelled. */
		const grounds = (start: HTMLElement): number[][] | null => {
			const layers: number[][] = [];
			let backdrops = [[0, 0, 0]];
			const at = start.getBoundingClientRect();
			const under = (v: Element) => {
				const r = v.getBoundingClientRect();
				return r.left < at.right && r.right > at.left && r.top < at.bottom && r.bottom > at.top;
			};
			for (let a: HTMLElement | null = start; a; a = a.parentElement) {
				if ([...a.querySelectorAll('video')].some((v) => shows(v) && under(v))) {
					backdrops = [
						[0, 0, 0],
						[255, 255, 255]
					];
					break;
				}
				const s = getComputedStyle(a);
				if (s.backgroundImage !== 'none') return null;
				const c = rgba(s.backgroundColor);
				if (c[3] > 0) layers.push(c);
				if (c[3] === 255) break;
			}
			return backdrops.map((back) => {
				let rgb = back;
				for (const c of [...layers].reverse()) {
					const alpha = c[3] / 255;
					rgb = rgb.map((v, i) => c[i] * alpha + v * (1 - alpha));
				}
				return rgb;
			});
		};
		let edge: Stop['edge'] = null;
		if (own !== null) {
			const hard = shadows(cs)
				.filter((s) => !s.inset && s.blur === 0 && s.spread > 0)
				.sort((a, b) => a.spread - b.spread);
			const colour = outlined ? cs.outlineColor : hard.at(-1)?.colour;
			const on = grounds(el.parentElement ?? el);
			if (colour && on) edge = { colour: rgba(colour), grounds: on };
		}

		// The room above and below what the control holds.
		let room: Stop['room'] = null;
		const kids = [...el.children].map((c) => c.getBoundingClientRect()).filter((r) => r.height);
		if (kids.length > 0) {
			room = {
				above: Math.min(...kids.map((r) => r.top)) - rect.top,
				below: rect.bottom - Math.max(...kids.map((r) => r.bottom))
			};
		}

		// `--accent` where the control sits and on the root, and the
		// ring's own colour on the root, as colours.
		const colourOf = (node: Element, property: string): number[] | null => {
			const value = getComputedStyle(node).getPropertyValue(property).trim();
			return value ? rgba(value).slice(0, 3) : null;
		};
		const accentHere = colourOf(el, '--accent');
		const accentRoot = colourOf(document.documentElement, '--accent');
		const ringColour = colourOf(document.documentElement, '--accent-ink');
		const accents =
			accentHere && accentRoot && ringColour
				? { here: accentHere, root: accentRoot, ring: ringColour }
				: null;

		if (shows(el)) {
			ringOn('the control', cs);
			if (chipReach !== null) ringOn('its chip', before);
		}

		const label =
			el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 40) ?? el.tagName;
		const kind: Kind = el.classList.contains('winctl-btn')
			? 'winctl'
			: el.classList.contains('brand')
				? 'brand'
				: el.classList.contains('nav-link')
					? 'nav'
					: el.classList.contains('rail-foot')
						? 'rail-foot'
						: el.classList.contains('seg-btn')
							? 'seg'
							: 'other';
		return {
			name: `${el.tagName.toLowerCase()}.${[...el.classList].join('.')} "${label}"`,
			ring: own === null ? null : grow(rect, own),
			chipRing,
			childRings,
			look: {
				outline: cs.outlineStyle,
				boxShadow: cs.boxShadow,
				borderRadius: cs.borderRadius
			},
			clips: clipsFor(el),
			drawn: outlined || (cs.boxShadow !== '' && cs.boxShadow !== 'none'),
			twice: outlined && shadows(cs).some((s) => !s.inset && s.blur === 0 && s.spread > 0),
			box: {
				left: rect.left,
				right: rect.right,
				top: rect.top,
				bottom: rect.bottom
			},
			inset,
			rule,
			room,
			kind,
			outlined:
				((outlined || (hasBefore && lined(before))) && shows(el)) ||
				relatedOutlined ||
				childOutlined,
			visible: shows(el),
			relatedRinged,
			relatedRings,
			outerRings,
			outlines: [
				...(outlined ? [grow(rect, px(cs.outlineWidth) + px(cs.outlineOffset))] : []),
				...(hasBefore && lined(before)
					? [
							grow(
								{
									left: (rect.left + rect.right) / 2 - px(before.width) / 2,
									right: (rect.left + rect.right) / 2 + px(before.width) / 2,
									top: (rect.top + rect.bottom) / 2 - px(before.height) / 2,
									bottom: (rect.top + rect.bottom) / 2 + px(before.height) / 2
								},
								px(before.outlineWidth) + px(before.outlineOffset)
							)
						]
					: [])
			],
			descendantRings,
			edge,
			accents,
			rings,
			appRing: ringColour,
			hovering: el.matches(':hover'),
			hits: selectors.filter((s) => el.matches(s))
		};
	}, selectors);
}

/** Resolves once nothing that scrolls the focused control has moved
 *  for three frames: a row scrolls a card into view smoothly. */
function settled(page: Page): Promise<void> {
	return page.evaluate(
		() =>
			new Promise<void>((done) => {
				let last = '';
				let still = 0;
				let frames = 0;
				const tick = () => {
					const parts: number[] = [window.scrollX, window.scrollY];
					for (let a = document.activeElement; a; a = a.parentElement) {
						parts.push(a.scrollLeft, a.scrollTop);
					}
					const now = parts.join(',');
					still = now === last ? still + 1 : 0;
					last = now;
					if (still >= 3 || ++frames > 120) done();
					else requestAnimationFrame(tick);
				};
				requestAnimationFrame(tick);
			})
	);
}

/** Resolves once every animation and transition on the page has run
 *  out, or after a second: a hovered row fades its fill in. */
export function still(page: Page): Promise<void> {
	return page.evaluate(() =>
		Promise.race([
			Promise.all(document.getAnimations().map((a) => a.finished.catch(() => {}))),
			new Promise((r) => setTimeout(r, 1_000))
		]).then(
			() => new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())))
		)
	);
}

/** A PNG screenshot's pixels as RGBA bytes, row by row. Playwright's
 *  pictures are 8-bit RGB or RGBA, not interlaced. Decoded here: the
 *  page's content policy refuses an image from a `data:` URL. */
function pngPixels(png: Buffer): { width: number; height: number; rgba: Uint8Array } {
	let at = 8;
	let width = 0;
	let height = 0;
	let channels = 0;
	const idat: Buffer[] = [];
	while (at < png.length) {
		const length = png.readUInt32BE(at);
		const type = png.toString('latin1', at + 4, at + 8);
		const data = png.subarray(at + 8, at + 8 + length);
		if (type === 'IHDR') {
			width = data.readUInt32BE(0);
			height = data.readUInt32BE(4);
			const [depth, colour, , , interlace] = [data[8], data[9], data[10], data[11], data[12]];
			if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0) {
				throw new Error(`unexpected PNG: depth ${depth}, colour ${colour}, interlace ${interlace}`);
			}
			channels = colour === 6 ? 4 : 3;
		} else if (type === 'IDAT') idat.push(data);
		else if (type === 'IEND') break;
		at += 12 + length;
	}
	const raw = zlib.inflateSync(Buffer.concat(idat));
	const stride = width * channels;
	const out = new Uint8Array(width * height * 4);
	const prev = new Uint8Array(stride);
	const line = new Uint8Array(stride);
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)];
		const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
		for (let i = 0; i < stride; i++) {
			const a = i >= channels ? line[i - channels] : 0;
			const b = prev[i];
			const c = i >= channels ? prev[i - channels] : 0;
			let v = src[i];
			if (filter === 1) v += a;
			else if (filter === 2) v += b;
			else if (filter === 3) v += (a + b) >> 1;
			else if (filter === 4) {
				const p = a + b - c;
				const pa = Math.abs(p - a);
				const pb = Math.abs(p - b);
				const pc = Math.abs(p - c);
				v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
			}
			line[i] = v & 0xff;
		}
		for (let x = 0; x < width; x++) {
			const o = (y * width + x) * 4;
			out[o] = line[x * channels];
			out[o + 1] = line[x * channels + 1];
			out[o + 2] = line[x * channels + 2];
			out[o + 3] = channels === 4 ? line[x * channels + 3] : 255;
		}
		prev.set(line);
	}
	return { width, height, rgba: out };
}

/** Whether something painted after the focused control covers its own
 *  ring. The ring is drawn once more in magenta, which nothing else on
 *  the page uses. What the control holds is hidden (its own thumb or
 *  poster may sit over its edge), and so is a smaller control laid on
 *  its box with at least half of itself inside it (a card's delete chip
 *  on its corner, a row's arrow over its end), and what floats over the
 *  page (a toast, the download bar): those are drawn over it by design.
 *  Then the window is pictured around it, and along the middle of the
 *  ring's outermost band, its straight runs and its rounded corners,
 *  magenta must show. Says which parts are covered and how much of
 *  each, or null when none is, or when the control draws no ring of its
 *  own (its chip's, or one on an element inside it, is not looked at). */
async function ringCovered(page: Page): Promise<string | null> {
	// The box is read again once the picture is taken: a control that
	// moved in between (a hover's lift that landed late) is pictured
	// again, once it has stopped.
	let moved = '';
	for (let attempt = 0; attempt < 4; attempt++) {
		const found = await ringCoveredOnce(page);
		if (found?.startsWith(MOVED)) {
			moved = found;
			await still(page);
			continue;
		}
		return found;
	}
	return `could not be read: ${moved}`;
}

/** A picture of part of the window, straight from DevTools, at the size
 *  the test laid the page out at. On CI's Xvfb runner, with Playwright's
 *  own screenshot, the episode grid's tiles were found elsewhere after
 *  the picture than before it, every time and only there, which reads
 *  as the page laid out again for the picture at another width. */
async function capture(
	page: Page,
	clip: { x: number; y: number; right: number; bottom: number }
): Promise<Buffer> {
	let cdp = sessions.get(page);
	if (!cdp) {
		cdp = await page.context().newCDPSession(page);
		sessions.set(page, cdp);
	}
	// DevTools takes the region in the page's coordinates, not the window's.
	const [left, top] = await page.evaluate(() => [
		window.visualViewport?.pageLeft ?? window.scrollX,
		window.visualViewport?.pageTop ?? window.scrollY
	]);
	const { data } = await cdp.send('Page.captureScreenshot', {
		format: 'png',
		clip: {
			x: clip.x + left,
			y: clip.y + top,
			width: clip.right - clip.x,
			height: clip.bottom - clip.y,
			scale: 1
		}
	});
	return Buffer.from(data, 'base64');
}

/** What ringCoveredOnce says when the control moved while it was being
 *  pictured. */
const MOVED = 'the control moved while its ring was pictured';

async function ringCoveredOnce(page: Page): Promise<string | null> {
	const geometry = await page.evaluate(() => {
		const el = document.activeElement as HTMLElement | null;
		if (!el || el === document.body) return null;
		// What is changed, and how to put it back: through the element's
		// style declaration, since the page's content policy refuses a
		// style attribute written from script.
		const saved: {
			e: HTMLElement;
			name: string;
			value: string;
			priority: string;
			styled: boolean;
		}[] = [];
		(window as unknown as { ringSaved: typeof saved }).ringSaved = saved;
		const touch = (e: HTMLElement, name: string, value: string) => {
			saved.push({
				e,
				name,
				value: e.style.getPropertyValue(name),
				priority: e.style.getPropertyPriority(name),
				styled: e.hasAttribute('style')
			});
			e.style.setProperty(name, value, 'important');
		};
		// A transition still running (a hover's lift) ends here, where the
		// ring is read, not after it is read.
		touch(el, 'transition', 'none');
		// And where it stands is held: a hover that comes or goes while it
		// is pictured (on CI's Xvfb the window's real pointer, which sits
		// over the page, takes the hover back from the test's whenever
		// the page is pictured) does not lift or drop it in between.
		const held = getComputedStyle(el);
		for (const name of ['transform', 'translate', 'scale', 'rotate'] as const) {
			touch(el, name, held.getPropertyValue(name));
		}
		const px = (v: string) => Number.parseFloat(v) || 0;
		const cs = getComputedStyle(el);
		const r = el.getBoundingClientRect();
		if (r.width <= 1 || r.height <= 1) return null;
		let inner = 0;
		let outer = 0;
		let colour: [string, string] | null = null;
		const parts = cs.boxShadow && cs.boxShadow !== 'none' ? cs.boxShadow.split(/,(?![^(]*\))/) : [];
		const hard = parts.map((shadow) => {
			const c = shadow.match(/\b(rgba?|color|oklab|oklch|lab|lch|hwb|hsla?)\([^)]*\)/)?.[0] ?? '';
			const [x = 0, y = 0, blur = 0, spread = 0] = (
				shadow.replace(c, '').match(/-?[\d.]+px/g) ?? []
			).map(px);
			const ring = !/\binset\b/.test(shadow) && x === 0 && y === 0 && blur === 0 && spread > 0;
			return { shadow, colour: c, spread, ring };
		});
		if (cs.outlineStyle !== 'none' && px(cs.outlineWidth) > 0) {
			inner = Math.max(0, px(cs.outlineOffset));
			outer = px(cs.outlineOffset) + px(cs.outlineWidth);
			colour = ['outline-color', '#ff00ff'];
		} else {
			const spreads = hard
				.filter((s) => s.ring)
				.map((s) => s.spread)
				.sort((a, b) => a - b);
			if (spreads.length === 0) return null;
			if (hard.some((s) => s.ring && !s.colour)) {
				throw new Error(`could not read the colour of a ring shadow: ${cs.boxShadow}`);
			}
			outer = spreads[spreads.length - 1];
			inner = spreads.length > 1 ? spreads[spreads.length - 2] : 0;
			colour = [
				'box-shadow',
				hard.map((s) => (s.ring ? s.shadow.replace(s.colour, '#ff00ff') : s.shadow)).join(',')
			];
		}
		if (outer - inner < 1) return null;
		touch(el, colour[0], colour[1]);
		for (const child of el.children) {
			if (child instanceof HTMLElement) touch(child, 'visibility', 'hidden');
		}
		// A smaller control laid on its box, at least half of it inside
		// (a card's delete chip on its corner, a row's arrow over its
		// end), is drawn on it by design. A neighbour that only reaches
		// into its edge, as the rows of a list do, is not hidden.
		const control = 'a[href], button, input, select, textarea, [tabindex]';
		const area = (w: number, h: number) => Math.max(0, w) * Math.max(0, h);
		for (const other of document.querySelectorAll<HTMLElement>(control)) {
			if (other === el || other.contains(el) || el.contains(other)) continue;
			const o = other.getBoundingClientRect();
			const within = area(
				Math.min(o.right, r.right) - Math.max(o.left, r.left),
				Math.min(o.bottom, r.bottom) - Math.max(o.top, r.top)
			);
			const size = area(o.width, o.height);
			if (size > 0 && size < area(r.width, r.height) && within >= size / 2) {
				touch(other, 'visibility', 'hidden');
			}
		}
		// What floats over the page (a toast, the download bar) covers
		// whatever scrolls under it, by design, and is not looked at.
		for (const other of document.body.querySelectorAll<HTMLElement>('*')) {
			if (other.contains(el) || el.contains(other)) continue;
			if (getComputedStyle(other).position === 'fixed') touch(other, 'visibility', 'hidden');
		}
		const radius = Math.max(
			px(cs.borderTopLeftRadius),
			px(cs.borderTopRightRadius),
			px(cs.borderBottomLeftRadius),
			px(cs.borderBottomRightRadius)
		);
		return {
			box: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
			inner,
			outer,
			radius,
			width: window.innerWidth,
			height: window.innerHeight,
			clientWidth: document.documentElement.clientWidth
		};
	});
	if (!geometry) {
		await putBack(page);
		return null;
	}
	const { box, outer, width, height, clientWidth } = geometry;
	const clip = {
		x: Math.max(0, Math.floor(box.left - outer - 1)),
		y: Math.max(0, Math.floor(box.top - outer - 1)),
		right: Math.min(width, Math.ceil(box.right + outer + 1)),
		bottom: Math.min(height, Math.ceil(box.bottom + outer + 1))
	};
	let shot: Buffer | null = null;
	try {
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		if (clip.right - clip.x >= 1 && clip.bottom - clip.y >= 1) {
			shot = await capture(page, clip);
		}
	} catch (error) {
		await putBack(page);
		throw error;
	}
	const now = await page.evaluate(() => {
		const r = (document.activeElement as HTMLElement | null)?.getBoundingClientRect();
		return r ? { left: r.left, right: r.right, top: r.top, bottom: r.bottom } : null;
	});
	if (
		!now ||
		Math.max(
			Math.abs(now.left - box.left),
			Math.abs(now.right - box.right),
			Math.abs(now.top - box.top),
			Math.abs(now.bottom - box.bottom)
		) > 0.5
	) {
		await putBack(page);
		const at = (b: Box | null) =>
			b ? [b.left, b.top, b.right, b.bottom].map((v) => v.toFixed(2)).join(',') : 'gone';
		return `${MOVED} (from ${at(box)} to ${at(now)}, window ${width} then ${await page.evaluate(() => window.innerWidth)}, page ${clientWidth} then ${await page.evaluate(() => document.documentElement.clientWidth)})`;
	}
	let found: string | null;
	try {
		found = shot ? await coverIn(page, shot, geometry, clip) : null;
	} finally {
		await putBack(page);
	}
	if (found) {
		const name = `covered-ring-${++coveredShots}.png`;
		fs.writeFileSync(test.info().outputPath(name), shot!);
		await test
			.info()
			.attach(name, { path: test.info().outputPath(name), contentType: 'image/png' });
		return `${found} (picture: covered-ring-${coveredShots}.png)`;
	}
	return null;
}

/** Undoes what ringCovered changed on the page, the transition last, so
 *  nothing eases back from magenta. */
async function putBack(page: Page) {
	await page.evaluate(() => {
		const w = window as unknown as {
			ringSaved?: {
				e: HTMLElement;
				name: string;
				value: string;
				priority: string;
				styled: boolean;
			}[];
		};
		const saved = w.ringSaved ?? [];
		delete w.ringSaved;
		const put = ({ e, name, value, priority }: (typeof saved)[number]) => {
			if (value) e.style.setProperty(name, value, priority);
			else e.style.removeProperty(name);
		};
		for (const s of [...saved].reverse()) if (s.name !== 'transition') put(s);
		for (const { e } of saved) {
			void getComputedStyle(e).outlineColor;
			void getComputedStyle(e).boxShadow;
			void getComputedStyle(e).visibility;
		}
		for (const s of saved) if (s.name === 'transition') put(s);
		// An element that had no style attribute is left with none.
		for (const { e, styled } of saved) {
			if (!styled && e.style.length === 0) e.removeAttribute('style');
		}
	});
}

/** Where the magenta ring in `shot` is missing, and what the page shows
 *  there, read while what ringCovered hid is still hidden. */
async function coverIn(
	page: Page,
	shot: Buffer,
	{ box, inner, outer, radius }: { box: Box; inner: number; outer: number; radius: number },
	clip: { x: number; y: number; right: number; bottom: number }
): Promise<string | null> {
	const img = pngPixels(shot);
	// The picture may be at a device scale other than one.
	const sx = img.width / (clip.right - clip.x);
	const sy = img.height / (clip.bottom - clip.y);
	const magenta = (x: number, y: number) => {
		const px = Math.floor((x - clip.x) * sx);
		const py = Math.floor((y - clip.y) * sy);
		if (px < 0 || py < 0 || px >= img.width || py >= img.height) return null;
		const i = (py * img.width + px) * 4;
		const [r, g, b] = [img.rgba[i], img.rgba[i + 1], img.rgba[i + 2]];
		return r - g > 100 && b - g > 100;
	};
	// The middle of the ring's outermost band follows the box's rounded
	// corners, grown by how far out it lies: straight runs along each
	// side, a quarter circle at each corner. A radius larger than the box
	// allows (a pill's 999px) is drawn as half the box's shorter side.
	const mid = (inner + outer) / 2;
	const rr = Math.min(radius, (box.right - box.left) / 2, (box.bottom - box.top) / 2);
	const arc = rr + mid;
	const points: Record<string, [number, number][]> = {
		top: [],
		right: [],
		bottom: [],
		left: [],
		corners: []
	};
	for (let x = box.left + rr; x <= box.right - rr; x++) {
		points.top.push([x, box.top - mid]);
		points.bottom.push([x, box.bottom + mid]);
	}
	for (let y = box.top + rr; y <= box.bottom - rr; y++) {
		points.left.push([box.left - mid, y]);
		points.right.push([box.right + mid, y]);
	}
	const centres: [number, number, number][] = [
		[box.right - rr, box.top + rr, -Math.PI / 2],
		[box.right - rr, box.bottom - rr, 0],
		[box.left + rr, box.bottom - rr, Math.PI / 2],
		[box.left + rr, box.top + rr, Math.PI]
	];
	const steps = Math.max(2, Math.ceil((arc * Math.PI) / 2));
	for (const [cx, cy, from] of centres) {
		for (let i = 1; i < steps; i++) {
			const t = from + ((Math.PI / 2) * i) / steps;
			points.corners.push([cx + arc * Math.cos(t), cy + arc * Math.sin(t)]);
		}
	}
	const covered: string[] = [];
	let measured = 0;
	let missed: [number, number] | null = null;
	for (const [name, list] of Object.entries(points)) {
		let seen = 0;
		let shown = 0;
		for (const [x, y] of list) {
			const hit = magenta(x, y);
			if (hit === null) continue;
			seen++;
			if (hit) shown++;
			else missed ??= [x, y];
		}
		measured += seen;
		// A corner's curve is drawn smoothed, so a few of its pixels are
		// part ring, part what lies under it.
		const least = name === 'corners' ? 0.9 : 0.98;
		if (seen > 0 && shown / seen < least) {
			covered.push(`${name} ${Math.round((100 * (seen - shown)) / seen)}%`);
		}
	}
	if (measured === 0) return 'not measured: none of it lies in the window';
	if (covered.length === 0) return null;
	const over = missed
		? await page.evaluate(
				([x, y]) =>
					document
						.elementsFromPoint(x, y)
						.slice(0, 3)
						.map((e) => `${e.tagName.toLowerCase()}.${[...e.classList].join('.')}`)
						.join(' > '),
				missed
			)
		: '';
	return `covered on ${covered.join(', ')}; at its first gap the page shows ${over || 'nothing'}`;
}

/** How many pictures of a covered ring the test has attached. */
let coveredShots = 0;

/** Moves focus with `key` until it comes round to where it began, and
 *  reads every stop, noting which of `selectors` each matches. The
 *  page's first Tab enters it at the top; its first Shift+Tab, at the
 *  bottom. Inside a dialog (`fresh: false`) the walk starts from where
 *  focus is, since a click outside would close it. */
export async function walk(
	page: Page,
	key: 'Tab' | 'Shift+Tab' | 'ArrowDown' | 'ArrowUp',
	{
		selectors = [],
		fresh = true,
		hovered,
		covered
	}: {
		selectors?: readonly string[];
		fresh?: boolean;
		hovered?: Stop[];
		/** Collects every stop whose own ring something painted after it
		 *  covers, at rest and, with `hovered`, under the mouse and with
		 *  the mouse on what is below it and to its right. */
		covered?: string[];
	} = {}
): Promise<Stop[]> {
	if (fresh) {
		await page.mouse.click(1, 1);
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	}
	const stops: Stop[] = [];
	const seen = new Set<string>();
	let wrapped = false;
	// Inside a dialog or a popover the walk starts on a control already
	// focused, which a key press may carry out of it: that one is read
	// first.
	if (!fresh) {
		const id = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			if (!el || el === document.body) return null;
			el.dataset.focusWalk ??= String(Math.random());
			return el.dataset.focusWalk;
		});
		const stop = id === null ? null : await readStop(page, selectors);
		if (id !== null && stop) {
			seen.add(id);
			stops.push(stop);
		}
	}
	for (let i = 0; i < 400; i++) {
		await page.keyboard.press(key);
		await settled(page);
		const id = await page.evaluate(() => {
			const el = document.activeElement as HTMLElement | null;
			if (!el || el === document.body) return null;
			el.dataset.focusWalk ??= String(Math.random());
			return el.dataset.focusWalk;
		});
		if (id === null) continue;
		if (seen.has(id)) {
			wrapped = true;
			break;
		}
		seen.add(id);
		const stop = await readStop(page, selectors);
		if (stop) stops.push(stop);
		const cover = async (how: string) => {
			if (!covered || !stop?.visible) return;
			const found = await ringCovered(page);
			if (found) covered.push(`${stop.name}, ${how}: its ring is ${found}`);
		};
		await cover('at rest');
		if (hovered && stop?.visible) {
			const { box } = stop;
			await page.mouse.move((box.left + box.right) / 2, (box.top + box.bottom) / 2);
			await settled(page);
			const under = await readStop(page, selectors);
			if (under) hovered.push(under);
			if (covered) {
				await still(page);
				await cover('under the mouse');
				// The mouse on what lies below it and to its right: a
				// hovered row or card beside it must not paint over its ring.
				const reach = stop.ring
					? Math.max(stop.ring.bottom - box.bottom, stop.ring.right - box.right)
					: 0;
				const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
				const beside = [
					{
						how: 'with the mouse on what is below it',
						x: (box.left + box.right) / 2,
						y: box.bottom + reach + 3
					},
					{
						how: 'with the mouse on what is to its right',
						x: box.right + reach + 3,
						y: (box.top + box.bottom) / 2
					}
				];
				for (const { how, x, y } of beside) {
					if (x >= size[0] - 1 || y >= size[1] - 1) continue;
					await page.mouse.move(x, y);
					await still(page);
					await cover(how);
				}
			}
			await page.mouse.move(1, 1);
		}
	}
	expect(wrapped, `${key} came round to where it began`).toBe(true);
	return stops;
}

const inside = (inner: Box, outer: Box) =>
	inner.left >= outer.left - 0.5 &&
	inner.right <= outer.right + 0.5 &&
	inner.top >= outer.top - 0.5 &&
	inner.bottom <= outer.bottom + 0.5;

/** Whether a stop shows a ring the eye can see: around itself, inside
 *  its box or on its chip when it is itself visible, or on an element
 *  inside, beside or hugging it; for a hidden control, also on a larger
 *  element around it. A soft shadow alone (a resting elevation) is not
 *  a ring. */
const ringed = (s: Stop) =>
	(s.visible && (s.ring !== null || s.inset !== null || s.chipRing !== null)) ||
	s.childRings.length > 0 ||
	s.relatedRinged ||
	(!s.visible && s.outerRings.length > 0);

/** One ring: its own (or its chip's), or one on an element inside it,
 *  however that element's ring is drawn, never both and never two. */
function assertOneRing(s: Stop, where: string) {
	const own = s.visible && (s.ring !== null || s.inset !== null || s.chipRing !== null) ? 1 : 0;
	expect
		.soft(
			own + s.descendantRings.length,
			`${where}: draws one ring (${own ? 'its own' : 'none of its own'}; inside it: ${s.descendantRings.join(', ') || 'none'})`
		)
		.toBeLessThanOrEqual(1);
}

/** Its own ring's outer band shows against what it is drawn on at 3:1
 *  (WCAG 1.4.11, non-text contrast), on every ground it may have. */
function assertEdge(s: Stop, where: string) {
	if (!s.visible || !s.edge) return;
	const [r, g, b, a] = s.edge.colour;
	for (const on of s.edge.grounds) {
		const ground = on as unknown as Rgb;
		const seen = composite([r, g, b], a / 255, ground);
		expect
			.soft(
				contrastRatio(seen, ground),
				`${where}: its ring's outer band shows on rgb(${on.map(Math.round).join(', ')})`
			)
			.toBeGreaterThanOrEqual(3);
	}
}

/** Whether a show's colour is set where the control sits: `--accent`
 *  there is not the root's. */
function inShowColour(s: Stop): boolean {
	return s.accents !== null && s.accents.here.some((v, i) => v !== s.accents!.root[i]);
}

/** Its own ring is not drawn in the show's colour: the app's ring is
 *  one colour on every page. Where the show's colour is the app's own,
 *  the two cannot be told apart and nothing is compared. */
function assertNotShowColour(s: Stop, where: string) {
	if (!s.visible || !s.edge || !s.accents || !inShowColour(s)) return;
	expect
		.soft(s.edge.colour.slice(0, 3), `${where}: its ring is drawn in the show's colour`)
		.not.toEqual(s.accents.here);
}

/** Every ring its focus shows is the app's: drawn in the colour the
 *  tokens give the ring, solid, wherever it is drawn. No control keeps
 *  a ring in a colour of its own (the brand's, a toast's, a show's,
 *  bone), nor a see-through one. */
function assertAppRing(s: Stop, where: string) {
	expect.soft(s.appRing, `${where}: the tokens give the ring a colour`).not.toBeNull();
	for (const ring of s.rings) {
		expect
			.soft(
				ring.colour,
				`${where}: the ring on ${ring.on} is rgba(${ring.colour.join(', ')}), not the app's`
			)
			.toEqual([...(s.appRing ?? []), 255]);
	}
}

export function assertStops(
	stops: Stop[],
	at: string,
	required: readonly Kind[],
	need: readonly string[] = [],
	least = 4
) {
	expect(
		stops.length,
		`${at}: the keyboard reached controls (${stops.map((s) => s.name).join(' | ')})`
	).toBeGreaterThanOrEqual(least);
	const kinds = new Set(stops.map((s) => s.kind));
	for (const k of required) {
		expect.soft(kinds.has(k), `${at}: the walk reached a ${k} control`).toBe(true);
	}
	for (const sel of need) {
		expect
			.soft(
				stops.some((s) => s.hits.includes(sel)),
				`${at}: the walk reached ${sel} (${stops.map((s) => s.name).join(' | ')})`
			)
			.toBe(true);
	}
	for (const s of stops) {
		const where = `${at}: ${s.name} ${JSON.stringify(s)}`;
		// Whole: inside the window and every box that clips it. A ring
		// drawn inside the box is whole when the box is.
		// A hidden control's own ring is not seen, so it is not held to it.
		const rings: { ring: Box; clips: Clip[] }[] = [];
		const ownRing = s.ring ?? (s.drawn ? s.box : null);
		if (ownRing && s.visible) rings.push({ ring: ownRing, clips: s.clips });
		if (s.chipRing && s.visible) rings.push({ ring: s.chipRing, clips: s.clips });
		rings.push(...s.childRings, ...s.relatedRings);
		for (const { ring, clips } of rings) {
			for (const c of clips) {
				expect.soft(inside(ring, c.box), `${where}: its ring is cut by ${c.name}`).toBe(true);
			}
		}
		// Drawn once: one ring, on the control, its chip, or one element
		// inside it, and not an outline and a ring shadow together.
		expect.soft(s.twice, `${where}: draws an outline and a ring shadow`).toBe(false);
		if (s.chipRing) {
			expect.soft(s.ring, `${where}: draws a ring beside its chip's`).toBeNull();
		}
		if (s.childRings.length > 0) {
			expect.soft(s.drawn, `${where}: draws a ring beside the one inside it`).toBe(false);
			expect.soft(s.childRings.length, `${where}: draws one ring inside it`).toBe(1);
		}
		if (s.relatedRinged || s.outerRings.length > 0) {
			expect
				.soft(
					s.visible && (s.ring !== null || s.inset !== null || s.chipRing !== null),
					`${where}: draws a ring beside the one around or beside it`
				)
				.toBe(false);
			for (const r of s.relatedRings) {
				expect.soft(r.contrast, `${where}: the ring on ${r.name} shows`).toBeGreaterThan(60);
			}
		}
		if (s.kind === 'winctl') {
			expect.soft(s.chipRing, `${where}: its chip carries the ring`).not.toBeNull();
		}
		assertOneRing(s, where);
		assertEdge(s, where);
		assertNotShowColour(s, where);
		assertAppRing(s, where);
		// Every control the keyboard reaches shows a ring the eye can see.
		expect.soft(ringed(s), `${where}: shows a ring`).toBe(true);
		// A ring drawn inside the box shows against what it is drawn on,
		// and nothing the control places inside its box covers it.
		if (s.inset) {
			expect.soft(s.inset.contrast, `${where}: its ring shows on its fill`).toBeGreaterThan(60);
			if (s.rule) {
				const within: Box = {
					left: s.box.left + s.inset.width,
					right: s.box.right - s.inset.width,
					top: s.box.top + s.inset.width,
					bottom: s.box.bottom - s.inset.width
				};
				expect.soft(inside(s.rule, within), `${where}: its rule covers its ring`).toBe(true);
			}
		}
		// The rail's mark sits evenly inside its ring.
		if (s.kind === 'brand' && s.room) {
			expect
				.soft(Math.abs(s.room.above - s.room.below), `${where}: the mark sits evenly in its ring`)
				.toBeLessThanOrEqual(1);
		}
	}
	// The rail's mark rings as the rail's links do.
	const nav = stops.find((s) => s.kind === 'nav');
	const brand = stops.find((s) => s.kind === 'brand');
	if (nav && brand)
		expect.soft(brand.look, `${at}: the mark's ring looks like a rail link's`).toEqual(nav.look);
}

/** The episode field's pill, read in one frame: its edge's colour and
 *  each of its shadows', soft ones included, as RGBA bytes, with the
 *  show's colour where it sits, the app's own, and the two colours the
 *  tokens draw the ring in. */
function readPill(page: Page) {
	return page.evaluate(() => {
		const pill = document.querySelector<HTMLElement>('.ep-jump-pill');
		if (!pill) return null;
		const ctx = document.createElement('canvas').getContext('2d', {
			willReadFrequently: true
		}) as CanvasRenderingContext2D;
		const rgba = (c: string) => {
			ctx.clearRect(0, 0, 1, 1);
			ctx.fillStyle = '#000';
			ctx.fillStyle = c;
			ctx.fillRect(0, 0, 1, 1);
			return [...ctx.getImageData(0, 0, 1, 1).data];
		};
		const token = (node: Element, name: string) =>
			rgba(getComputedStyle(node).getPropertyValue(name).trim());
		const cs = getComputedStyle(pill);
		const shadows =
			!cs.boxShadow || cs.boxShadow === 'none'
				? []
				: cs.boxShadow
						.split(/,(?![^(]*\))/)
						.map((s) =>
							rgba(s.match(/\b(rgba?|color|oklab|oklch|lab|lch|hwb|hsla?)\([^)]*\)/)?.[0] ?? '')
						);
		const active = document.activeElement;
		return {
			border: rgba(cs.borderTopColor),
			shadows,
			show: token(pill, '--accent'),
			app: token(document.documentElement, '--accent'),
			ring: token(document.documentElement, '--accent-ink'),
			gap: token(document.documentElement, '--ink-000'),
			focus: active ? `${active.tagName.toLowerCase()}.${[...active.classList].join('.')}` : ''
		};
	});
}

/** The episode field's pill marks focus with the app's ring and nothing
 *  of the show's: with the field focused, and with a number typed and
 *  its Go button focused, its edge is as it rests or in the ring's
 *  colour, and every shadow it draws, a glow included, is one of the
 *  ring's two bands. The page sets a colour of the show's that is not
 *  the app's, or the reads could not tell. Ends with the field empty
 *  and nothing focused. */
export async function assertFieldEdge(page: Page, at: string) {
	const field = page.locator('input.jump-input').first();
	await field.scrollIntoViewIfNeeded();
	await page.mouse.move(1, 1);
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await field.fill('');
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
	await still(page);
	const rest = await readPill(page);
	expect(rest, `${at}: the episode field is there`).not.toBeNull();
	if (!rest) return;
	expect(rest.show, `${at}: the page sets a colour of the show's`).not.toEqual(rest.app);
	expect(rest.show, `${at}: the show's colour is not the ring's`).not.toEqual(rest.ring);
	const held = async (what: string, focus: string) => {
		await still(page);
		const now = await readPill(page);
		expect(now?.focus, `${at}, ${what}: has focus`).toContain(focus);
		if (!now) return;
		expect
			.soft(
				[rest.border, now.ring],
				`${at}, ${what}: the pill's edge is rgba(${now.border.join(', ')}), neither as it rests nor the ring's`
			)
			.toContainEqual(now.border);
		for (const shadow of now.shadows) {
			expect
				.soft(
					[now.ring, now.gap],
					`${at}, ${what}: the pill draws a shadow in rgba(${shadow.join(', ')}), not one of the ring's bands`
				)
				.toContainEqual(shadow);
		}
		return now;
	};
	await field.focus();
	const focused = await held('the field focused', 'jump-input');
	// The pill carries the field's ring: the field turns its own off.
	expect
		.soft(focused?.shadows ?? [], `${at}, the field focused: the pill carries the ring`)
		.toContainEqual(rest.ring);
	await field.fill('3');
	const go = page.locator('.ep-jump-go').first();
	await expect(go).toBeEnabled();
	await go.focus();
	await held('its Go button focused', 'ep-jump-go');
	await field.fill('');
	await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
}

/** The episode jumped to, focused while its highlight is up, with
 *  motion on: the highlight pulses in the show's colour, and an
 *  animation outranks a focus rule. `target` is what takes focus in
 *  the highlighted row, `drawn` what the highlight is drawn on inside
 *  it (null: the target itself). The element the highlight is drawn on
 *  runs no animation and has no hard-edged band of its own; where that
 *  is the focused element, its shadow is the app's ring and no more. */
export async function assertJumpedRing(page: Page, at: string, target: string, drawn: string | null) {
	// A highlight left by an earlier jump runs out first: jumping to the
	// episode already highlighted does not start its seconds again.
	await expect(page.locator('li.ep-highlight')).toHaveCount(0, { timeout: 10_000 });
	await page.emulateMedia({ reducedMotion: 'no-preference' });
	try {
		// The pointer leaves the episodes: the one beside the jumped-to
		// episode gives the resting edge, and a hover would change it.
		await page.mouse.move(1, 1);
		await page.locator('input.jump-input').first().fill('3');
		await page.locator('.ep-jump-go').first().focus();
		await page.keyboard.press('Enter');
		const jumped = page.locator(`li.ep-highlight ${target}`);
		await expect(jumped).toHaveCount(1);
		// Focus is not on it yet: the highlight pulses, as it always has
		// for an episode that is not focused.
		const pulsing = await jumped.evaluate(
			(el, drawn) => getComputedStyle(drawn ? el.querySelector(drawn)! : el).animationName,
			drawn
		);
		expect
			.soft(pulsing, `${at}: the jumped-to episode pulses while it is not focused`)
			.not.toBe('none');
		await jumped.focus();
		// With motion on, focus eases the highlighted episode's look to
		// a focused one's: a show page's tile its edge and shadow, the
		// player's card its picture's shadow. A read within those
		// transitions gets a value partway, so they end first.
		await jumped.evaluate(
			(el, drawn) =>
				Promise.all(
					[el, drawn ? el.querySelector(drawn) : null]
						.flatMap((node) => node?.getAnimations() ?? [])
						.map((a) => a.finished.catch(() => {}))
				),
			drawn
		);
		const read = await jumped.evaluate(
			(el, { drawn, target }) => {
				const on = drawn ? el.querySelector(drawn) : el;
				if (!(el instanceof HTMLElement) || !on) return null;
				// An episode's own edge, off one that is not highlighted.
				const other = document.querySelector(`li:not(.ep-highlight) ${target}`);
				// The app's ring as this page resolves it, off a probe.
				const probe = document.createElement('div');
				probe.style.setProperty('box-shadow', 'var(--ring)');
				document.body.append(probe);
				const ring = getComputedStyle(probe).boxShadow;
				probe.remove();
				const style = getComputedStyle(on);
				return {
					held: el.matches(':focus-visible') && el.closest('li.ep-highlight') !== null,
					animation: style.animationName,
					shadow: style.boxShadow,
					own: getComputedStyle(el).boxShadow,
					edge: getComputedStyle(el).borderTopColor,
					resting: other ? getComputedStyle(other).borderTopColor : null,
					ring
				};
			},
			{ drawn, target }
		);
		expect(read, `${at}: the jumped-to episode is there`).not.toBeNull();
		if (!read) return;
		expect(read.held, `${at}: the jumped-to episode is focused while highlighted`).toBe(true);
		expect(read.ring, `${at}: the page resolves the app's ring`).toMatch(/0px 0px 0px 4px/);
		expect.soft(read.animation, `${at}: the focused jumped-to episode runs no pulse`).toBe('none');
		expect
			.soft(read.own, `${at}: the focused jumped-to episode draws the app's ring`)
			.toBe(read.ring);
		// Its edge is the one an episode beside it has, not the show's.
		expect.soft(read.resting, `${at}: an episode beside it gives its edge`).not.toBeNull();
		expect
			.soft(read.edge, `${at}: the focused jumped-to episode has a resting edge`)
			.toBe(read.resting);
		if (drawn) {
			// A band with no blur and some reach is a ring.
			expect
				.soft(read.shadow, `${at}: ${drawn} draws no band of its own under the ring`)
				.not.toMatch(/\) 0px 0px 0px [1-9]/);
		}
	} finally {
		await page.emulateMedia({ reducedMotion: 'reduce' });
	}
}

export const views = [
	{ label: 'smallest', width: 960, height: 600 },
	{ label: 'desktop', width: 1440, height: 900 }
] as const;

/** Under the mouse, a hover style must neither replace a control's
 *  ring nor add a second one. */
export function assertHovered(stops: Stop[], at: string) {
	for (const s of stops) {
		const where = `${at}: ${s.name} ${JSON.stringify(s)}`;
		expect.soft(s.hovering, `${where}: is under the mouse`).toBe(true);
		expect.soft(ringed(s), `${where}: shows a ring`).toBe(true);
		expect.soft(s.twice, `${where}: draws an outline and a ring shadow`).toBe(false);
		// A hover style that rings an element inside it adds a second.
		assertOneRing(s, where);
		assertEdge(s, where);
		// Nor may it draw the ring in another colour.
		assertAppRing(s, where);
	}
}

/** In a forced-colours theme, which drops every box shadow: every stop
 *  shows an outline, whole, and a window button only on its chip. */
export function assertForced(
	stops: Stop[],
	at: string,
	required: readonly Kind[],
	need: readonly string[] = [],
	least = 4
) {
	expect(stops.length, `${at}: the keyboard reached controls`).toBeGreaterThanOrEqual(least);
	const kinds = new Set(stops.map((s) => s.kind));
	for (const k of required) {
		expect.soft(kinds.has(k), `${at}: the walk reached a ${k} control`).toBe(true);
	}
	for (const sel of need) {
		expect
			.soft(
				stops.some((s) => s.hits.includes(sel)),
				`${at}: the walk reached ${sel}`
			)
			.toBe(true);
	}
	for (const s of stops) {
		const where = `${at}: ${s.name} ${JSON.stringify(s)}`;
		expect.soft(s.outlined, `${where}: draws an outline`).toBe(true);
		const outlines: { ring: Box; clips: Clip[] }[] = [
			...(s.visible ? s.outlines.map((ring) => ({ ring, clips: s.clips })) : []),
			...s.relatedRings
		];
		for (const { ring, clips } of outlines) {
			for (const c of clips) {
				expect.soft(inside(ring, c.box), `${where}: its outline is cut by ${c.name}`).toBe(true);
			}
		}
		if (s.kind === 'winctl') {
			expect.soft(s.outlines.length, `${where}: only its chip draws an outline`).toBe(1);
			expect.soft(s.look.outline, `${where}: the button draws none`).toBe('none');
		}
		// The theme is in force: a rail link's own ring, a shadow, is gone.
		if (s.kind === 'nav') {
			expect.soft(s.look.boxShadow, `${where}: the theme dropped its shadow`).toBe('none');
		}
	}
}

/** Emulates a forced-colours theme, or none. */
export async function forcedColours(page: Page, on: boolean) {
	await page.emulateMedia({
		reducedMotion: 'reduce',
		forcedColors: on ? 'active' : 'none'
	});
	expect(await page.evaluate(() => matchMedia('(forced-colors: active)').matches)).toBe(on);
}

/** The pages every walk covers, each with how to reach it from Home
 *  and the controls it must reach. With the video sources switched on,
 *  Settings holds the sources' list too, its switches and its Check
 *  now. */
export function pagesOf(page: Page, on = false) {
	return [
		{
			label: 'home',
			need: [],
			required: ['winctl', 'brand', 'nav', 'rail-foot'],
			go: async () => {
				await expect(page.getByText(/top rated/i).first()).toBeVisible({
					timeout: 15_000
				});
			}
		},
		{
			label: 'show',
			need: [],
			required: ['winctl', 'brand', 'nav', 'rail-foot', 'seg'],
			go: async () => {
				await page.locator(`a[href$="/anime/${topRated[0].id}"]`).first().click();
				await expect.poll(() => page.url()).toContain(`/anime/${topRated[0].id}`);
				await expect(page.locator('button.ep-tile').first()).toBeVisible({
					timeout: 15_000
				});
			}
		},
		{
			// A number typed into the episode field turns on its Go button,
			// which sits inside the field's pill.
			label: 'show, an episode typed',
			need: ['.ep-jump-go'],
			required: ['winctl', 'brand', 'nav', 'rail-foot', 'seg'],
			go: async () => {
				await page.locator(`a[href$="/anime/${topRated[0].id}"]`).first().click();
				await expect.poll(() => page.url()).toContain(`/anime/${topRated[0].id}`);
				const field = page.locator('input.jump-input').first();
				await expect(field).toBeVisible({ timeout: 15_000 });
				await field.fill('3');
				await expect(page.locator('.ep-jump-go').first()).toBeEnabled();
			}
		},
		{
			label: 'settings',
			need: on
				? ['[data-testid="sources-check-on"]', 'li[data-source] input[type="checkbox"]']
				: [],
			required: ['winctl', 'brand', 'nav', 'rail-foot', 'seg'],
			go: async () => {
				await page.locator('a.nav-link[href$="/settings"]').click();
				await expect.poll(() => page.url()).toContain('/settings');
				await expect(page.locator('select.select-input').first()).toBeVisible({
					timeout: 15_000
				});
				if (on) {
					await expect(page.locator('li[data-source]')).toHaveCount(3, { timeout: 15_000 });
					await expect(page.locator('[data-testid="sources-check-on"]')).toBeVisible();
				}
			}
		},
		{
			label: 'search',
			need: [],
			required: ['winctl', 'brand', 'nav', 'rail-foot'],
			go: async () => {
				await expect(page.getByText(/top rated/i).first()).toBeVisible({
					timeout: 15_000
				});
				const input = page.locator('input[type="search"]').first();
				await input.fill('fullmetal');
				await input.press('Enter');
				await expect.poll(() => page.url()).toContain('/search');
				await expect(page.locator('a.card-link').first()).toBeVisible({
					timeout: 15_000
				});
			}
		}
	] as const;
}

/** Shots of the window buttons and the rail's mark, each focused from
 *  the keyboard. */
export async function shoot(page: Page, suffix: string) {
	const testInfo = test.info();
	const focusByKeys = async (selector: string) => {
		await page.mouse.click(1, 1);
		await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
		for (let i = 0; i < 400; i++) {
			await page.keyboard.press('Tab');
			if (await page.evaluate((s) => document.activeElement?.matches(s) ?? false, selector)) {
				return;
			}
		}
		throw new Error(`the keyboard never reached ${selector}`);
	};
	const width = await page.evaluate(() => window.innerWidth);
	for (const [i, label] of ['minimize', 'maximize', 'close'].entries()) {
		await focusByKeys(`.winctl-btn:nth-child(${i + 1})`);
		await page.screenshot({
			path: testInfo.outputPath(`winctl-${label}-${suffix}.png`),
			clip: { x: width - 220, y: 0, width: 220, height: 80 }
		});
	}
	await focusByKeys('a.brand');
	await page.screenshot({
		path: testInfo.outputPath(`brand-${suffix}.png`),
		clip: { x: 0, y: 0, width: 160, height: 200 }
	});
}

/** One row, which Continue Watching guesses: it records no show. */
export const guessedHistory = [{ id: 'allmanga-test-show', ep_no: '5', title: 'Continue Test Show' }];

export const continueEpisodes = Array.from({ length: 12 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));

/** A message from the shipped English catalogue. */
export function message(file: string, key: string): string {
	const p = path.resolve(__dirname, '../../frontend/messages/en', `${file}.json`);
	return JSON.parse(fs.readFileSync(p, 'utf8'))[key] as string;
}

/** Mounts the first page again, so it asks through the stubs in place
 *  now (see home-continue.spec.ts). */
export async function remount(page: Page) {
	const url = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(url, { waitUntil: 'domcontentloaded' });
}

/** Replaces the page's EventSource with one that stays open and says
 *  nothing: a download started then stays in flight. */
export async function silentStreams(page: Page) {
	await page.evaluate(() => {
		class SilentSource {
			readonly url: string;
			readyState = 1;
			constructor(url: string) {
				this.url = url;
			}
			addEventListener() {}
			removeEventListener() {}
			close() {
				this.readyState = 2;
			}
		}
		(window as unknown as { EventSource: unknown }).EventSource = SilentSource;
	});
}

/** The backend's recorded watch-order answers for the acceptance
 *  scenarios (tests/fixtures/watch-order/scenarios), by the case's name. */
function scenarioAnswer(file: string, name: string): unknown {
	const scenario = JSON.parse(
		fs.readFileSync(
			path.resolve(__dirname, '../../tests/fixtures/watch-order/scenarios', `${file}.json`),
			'utf8'
		)
	) as { cases: { name: string; answer: unknown }[] };
	const found = scenario.cases.find((c) => c.name.includes(name));
	if (!found) throw new Error(`no case "${name}" in ${file}.json`);
	return found.answer;
}

/** A small poster, answered for every image the app asks for when a
 *  test wants its posters to load. */
const posterPng = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOYlheFFTEMLQkAP8ZXgdWlhMYAAAAASUVORK5CYII=',
	'base64'
);

/** `answer` with a poster on every entry it names, and three entries
 *  with posters in every empty stack of posters, so a poster stack is
 *  drawn from loaded posters rather than blank frames. */
function withPosters<T>(answer: T): T {
	const poster = (id: string) => `https://posters.invalid/${id}.png`;
	const stacked = ['p1', 'p2', 'p3'].map((id) => ({
		id,
		title: `Saga ${id}`,
		subtype: 'TV',
		start: '2010-01-01',
		episodes: 12,
		status: 'finished',
		poster: poster(id),
		cover: null
	}));
	const dress = (v: unknown): unknown => {
		if (Array.isArray(v)) return v.map(dress);
		if (!v || typeof v !== 'object') return v;
		const o: Record<string, unknown> = Object.fromEntries(
			Object.entries(v).map(([k, x]) => [k, dress(x)])
		);
		if ('poster' in o && typeof o.id === 'string') o.poster = poster(o.id);
		if (Array.isArray(o.posters) && o.posters.length === 0) o.posters = stacked;
		return o;
	};
	return dress(answer) as T;
}

/** Answers every image request with `posterPng`. */
export async function servePosters(page: Page) {
	await page.route('**/api/image**', (r) =>
		answer(r, { status: 200, contentType: 'image/png', body: posterPng })
	);
}

/** A show the backend places mid-run with another entry part-watched:
 *  the strip shows its tiles, the line for the entry being watched and
 *  the franchise link, and the franchise page resumes the entry being
 *  watched. Every entry carries a poster, and the posters load. */
export const stripShow = {
	...topRated[0],
	id: '42',
	canonical_title: 'Saga: Second Arc'
};
export const stripAnswer = withPosters(
	scenarioAnswer(
		'detail-watch-order-strip',
		'keeps the franchise link beside the card for the entry being watched'
	)
);
export const franchiseAnswer = withPosters(
	scenarioAnswer('franchise-page', 'resumes the title being watched, and says where it is')
);
/** A show whose franchise page cannot be read: it offers to try again. */
export const unreadShow = { ...stripShow, id: '43' };

/** How a button looks at rest: what an outline button's style sets. */
export function buttonLook(page: Page, selector: string) {
	return page
		.locator(selector)
		.first()
		.evaluate((el) => {
			const s = getComputedStyle(el);
			return {
				display: s.display,
				fontFamily: s.fontFamily,
				fontSize: s.fontSize,
				fontWeight: s.fontWeight,
				letterSpacing: s.letterSpacing,
				textTransform: s.textTransform,
				color: s.color,
				backgroundColor: s.backgroundColor,
				border: `${s.borderTopWidth} ${s.borderTopStyle} ${s.borderTopColor}`,
				borderRadius: s.borderTopLeftRadius,
				padding: `${s.paddingTop} ${s.paddingRight} ${s.paddingBottom} ${s.paddingLeft}`
			};
		});
}

/** A server for the captions media fixture, standing in for a
 *  provider's CDN (see player-start.spec.ts). */
export async function mediaServer(): Promise<{ origin: string; close: () => void }> {
	const dir = path.join(__dirname, 'fixtures', 'captions');
	const types: Record<string, string> = {
		'.m3u8': 'application/vnd.apple.mpegurl',
		'.ts': 'video/mp2t'
	};
	const server = http.createServer((req, res) => {
		const name = path.basename(new URL(req.url ?? '/', 'http://x').pathname);
		const file = path.join(dir, name);
		if (!existsSync(file)) {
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
	return { origin: `http://127.0.0.1:${port}`, close: () => server.close() };
}

export async function walkPlayer(origin: string) {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-focus-rings-player-'));
	writeReplayConfig(profile, 'locale = "en"\n');
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile }
	);
	try {
		const page = await appWindow(app);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const play = await routeRealPlay(page, {
			profile,
			settings: { locale: 'en', use_custom_player_controls: true },
			stream: { upstreamUrl: `${origin}/master.m3u8`, mediaKind: 'hls' }
		});
		// The opening runs from the first second, so the skip button shows;
		// the session is a guess, so the note under the player asks about
		// it.
		await page.route('**/api/**', async (r) => {
			const p = new URL(r.request().url()).pathname;
			const j = (body: unknown) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (p.startsWith('/api/aniskip/')) {
				return j([{ skip_type: 'op', start_time: 1, end_time: 600 }]);
			}
			if (p === '/api/history/link-verdict') return j({ offer: 'guess', kept: false });
			if (p === '/api/history/link-group') return j([continueHistory[0].id]);
			if (p === '/api/history/card-lines') {
				return j(cardLinesAnswer(r.request().postDataJSON()));
			}
			// A mapping no play stored: the card's show is a guess.
			if (p.endsWith('/played')) return j(null);
			return r.fallback();
		});
		await remount(page);
		await sizeViewport(page, 1440, 900);
		await playFromContinue(page, play);
		const skip = page.locator('.player-skip-btn');
		await expect(skip).toBeVisible({ timeout: 30_000 });
		const hold = () =>
			page.evaluate(() => {
				const video = document.querySelector('video');
				if (!video) return;
				video.pause();
				video.currentTime = 2;
			});
		await hold();
		await expect(page.locator('.guess-slip .act').first()).toBeVisible({
			timeout: 15_000
		});
		// A number typed into the episode field turns on its Go button,
		// inside the field's pill.
		await page.locator('input.jump-input').first().fill('3');
		await expect(page.locator('.ep-jump-go').first()).toBeEnabled();
		const needs = ['.player-skip-btn', '.guess-slip .act', '.guess-slip .hide', '.ep-jump-go'];
		// The controls that drew their ring in the show's colour.
		const appRinged = ['.player-skip-btn', '.guess-slip .act', '.guess-slip .hide'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				// Held inside the button's window while the walk runs.
				await hold();
				await expect(skip).toBeVisible();
				const at = `the player${forced ? ', forced colours' : ''}, ${key}`;
				// Forward, the walk also rests the mouse on every stop.
				const hovered: Stop[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: needs,
					hovered: underMouse ? hovered : undefined
				});
				if (forced) assertForced(stops, at, [], needs);
				else {
					assertStops(stops, at, [], needs);
					// The show's colour is not the app's here, or the walk could
					// not tell a ring in one from a ring in the other.
					expect(
						stops.some(inShowColour),
						`${at}: the player sets a colour of the show's that is not the app's`
					).toBe(true);
					for (const s of stops) {
						if (!s.hits.some((h) => appRinged.includes(h))) continue;
						expect
							.soft(s.edge?.colour.slice(0, 3), `${at}: ${s.name} draws the app's ring`)
							.toEqual(s.accents?.ring);
					}
				}
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
			}
		}
		await forcedColours(page, false);
		// The jump: the list highlights the episode it jumped to, for a
		// few seconds, and that card, focused, rings once.
		await page.locator('input.jump-input').first().fill('3');
		await page.locator('.ep-jump-go').first().focus();
		await page.keyboard.press('Enter');
		const jumped = page.locator('li.ep-highlight .ep-card');
		await expect(jumped).toHaveCount(1);
		await jumped.focus();
		const stop = await readStop(page, ['li.ep-highlight .ep-card']);
		expect(stop, 'the jumped-to card has focus').not.toBeNull();
		assertStops([stop!], 'the player, the jumped-to card', [], ['li.ep-highlight .ep-card'], 1);
		await assertJumpedRing(page, 'the player', '.ep-card', '.ep-card-thumb');
		// The episode field's pill: the app's ring, and nothing of the
		// show's.
		await assertFieldEdge(page, 'the player');
	} finally {
		await stopApp(app);
	}
}

/** The Continue card's show with its sixth episode as its last: the
 *  episode the card plays is the show's finale, so its end brings up the
 *  Up next card for what the franchise puts after it. */
export const finaleShow = { ...continueKitsuMatch, episode_count: 6 };
/** The backend's recorded Up next answer for a scenario case, and the
 *  links its rows carry. */
function upNextAnswer(name: string): { answer: unknown; hrefs: string[] } {
	const answer = scenarioAnswer('play-up-next', name) as {
		card: {
			kind: 'entry' | 'franchise';
			card: {
				kind?: string;
				id?: string;
				entry?: { id: string };
				entries?: { id: string }[];
			};
		};
	};
	const { kind, card } = answer.card;
	const hrefs =
		kind === 'franchise'
			? [`/anime/${card.id}/franchise`]
			: card.kind === 'unaired'
				? []
				: (card.entries ?? [card.entry!]).map((e) => `/anime/${e.id}`);
	return { answer, hrefs };
}
/** The card's forms, as the backend answers them: one entry after the
 *  show, a fork of two, one that has not aired, whose row links
 *  nowhere, and the end of a chain, which links to the franchise page.
 *  The answers were recorded for another show (Kitsu id 42), so the
 *  chain's end links to that show's franchise page, not the played
 *  one's: the card draws what the backend answers, whichever show. */
export const upNextForms = [
	{
		label: 'one entry',
		...upNextAnswer('names the next entry once the video ends'),
		needs: ['.up-next a.row', '.up-next .dismiss']
	},
	{
		label: 'a fork',
		...upNextAnswer('lists the ways on at a fork'),
		needs: ['.up-next .choices a.row', '.up-next .dismiss']
	},
	{
		label: 'an entry not aired',
		...upNextAnswer('shows a next entry that has not aired'),
		needs: ['.up-next .dismiss']
	},
	{
		label: 'the end of a chain',
		...upNextAnswer('offers the whole franchise at the end of a chain'),
		needs: ['.up-next a.row.franchise', '.up-next .dismiss']
	},
	{
		// The franchise's posters load: the stack fans them, not blank
		// frames.
		label: 'the end of a chain, its posters loaded',
		...upNextAnswer('offers the whole franchise at the end of a chain'),
		posters: true,
		needs: ['.up-next a.row.franchise', '.up-next .dismiss']
	}
] as {
	label: string;
	answer: unknown;
	hrefs: string[];
	needs: string[];
	posters?: boolean;
}[];

/** Plays the finale with `form`'s answer, brings the Up next card up
 *  at the video's end and walks it. */
export async function walkUpNext(origin: string, form: (typeof upNextForms)[number]) {
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-focus-rings-up-next-'));
	writeReplayConfig(profile, 'locale = "en"\n');
	const app = await launchPackagedApp(
		{
			...process.env,
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile }
	);
	try {
		const page = await appWindow(app);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		const play = await routeRealPlay(page, {
			profile,
			settings: { locale: 'en', use_custom_player_controls: true },
			stream: { upstreamUrl: `${origin}/master.m3u8`, mediaKind: 'hls' },
			show: { match: finaleShow, episode: continueKitsuEpisode6 }
		});
		if (form.posters) await servePosters(page);
		await page.route('**/api/**', async (r) => {
			const p = new URL(r.request().url()).pathname;
			const j = (body: unknown) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (p === `/api/watch-order/${finaleShow.id}/up-next`) {
				return j(form.posters ? withPosters(form.answer) : form.answer);
			}
			return r.fallback();
		});
		await sizeViewport(page, 1440, 900);
		await playFromContinue(page, play);
		await expect(page.locator('video')).toBeVisible({ timeout: 30_000 });
		await expect
			.poll(
				() =>
					page.evaluate(() => {
						const d = document.querySelector('video')?.duration ?? 0;
						return Number.isFinite(d) && d > 0;
					}),
				{ timeout: 30_000 }
			)
			.toBe(true);
		await page.evaluate(() => {
			const video = document.querySelector('video')!;
			video.currentTime = video.duration;
		});
		const card = page.locator('.up-next');
		await expect(card).toBeVisible({ timeout: 30_000 });
		// The card names what follows: each row links to its entry.
		const rows = card.locator('a.row');
		await expect(rows).toHaveCount(form.hrefs.length);
		for (const [i, href] of form.hrefs.entries()) {
			await expect(rows.nth(i)).toHaveAttribute('href', new RegExp(`${href}$`));
		}
		if (form.posters) {
			await expect
				.poll(() =>
					card
						.locator('.fan-card img')
						.evaluateAll(
							(imgs) =>
								imgs.length === 3 && imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0)
						)
				)
				.toBe(true);
		}
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				await expect(card, 'the card stays up for the walk').toBeVisible();
				const at = `the Up next card, ${form.label}${forced ? ', forced colours' : ''}, ${key}`;
				const hovered: Stop[] = [];
				const covered: string[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: form.needs,
					hovered: underMouse ? hovered : undefined,
					covered: forced ? undefined : covered
				});
				if (forced) assertForced(stops, at, [], form.needs);
				else assertStops(stops, at, [], form.needs);
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
				expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
			}
		}
	} finally {
		await stopApp(app);
	}
}
