/**
 * Under reduced motion nothing in the packaged app moves — asserted in
 * its own Chromium, where CSS animations and transitions are real.
 *
 * The page is emulated as `prefers-reduced-motion: reduce` before the
 * app's first real load, the way a desktop setting reaches it, and
 * each main surface is then walked: Home (the hero, the rails, a
 * Continue Watching card hovered and deleted, the row's header action
 * hovered open), a show's page (loaded
 * and scrolled) and the player with its overlay. At each step
 * `document.getAnimations()` — every CSS animation, CSS transition and
 * Web Animation on the page — must hold nothing that moves.
 *
 * "Moves" means running with time in it. A transition the stylesheet
 * gives no duration but a delay (the player's start veil waits 400 ms
 * before its loader shows, so a fast load never flashes it) is a pending
 * zero-length switch: it changes the property at once when the delay
 * ends and draws no frame in between, so it is not counted.
 *
 * What `getAnimations()` cannot see: the loader's Lottie, which draws
 * from its own frame loop, and the hero parallax, which is a transform
 * set from script on scroll. The acceptance tier covers both
 * (frontend/tests/acceptance/reduced-motion-*.test.ts): the loader
 * through its stub, the parallax on Home and a show's page by scrolling
 * them.
 *
 * One scenario runs the same hover and delete with motion on and
 * requires that something does move, so the check cannot pass by
 * looking at a page where nothing could.
 *
 * With motion on, a jump's spotlight also has to unwind the way it is
 * drawn to: the other episodes, dimmed while it lasts, fade back in
 * over 1.4 s when it ends instead of snapping back, on a show's page
 * and on the player alike, and a dimmed one under the pointer still
 * eases its lift. A player card that a switch in flight disables greys
 * and comes back at once. And an episode that cannot be played stays
 * dimmed through a spotlight under reduced motion, where the
 * spotlight dims nothing.
 *
 * Standing still must not mean hidden: one scenario checks that the
 * Continue Watching cards, once landed, show their artwork and text with
 * the animations that reveal them taken off.
 *
 * The backend's API is stubbed per request, as in home-continue.spec.ts,
 * so nothing depends on Kitsu or the provider being reachable.
 */
import {
	type ElectronApplication,
	type Locator,
	type Page
} from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	appInfo,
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
	packagedBinary,
	stopApp,
	stopDeadApp
} from './launch';
import { answer } from './stubs';

/** Two rows: the first resolves to the stubbed show and is the one
 *  deleted, so the second has a gap to close. */
const history = [
	{ id: 'allmanga-test-show', ep_no: '5', title: 'Continue Test Show' },
	{ id: 'allmanga-second-show', ep_no: '2', title: 'Second Test Show' }
];

const episodes = Array.from({ length: 12 }, (_, i) => ({
	...continueKitsuEpisode6,
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`
}));

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A 1×1 PNG: artwork that loads and decodes, so a card can show it. */
const PIXEL = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
	'base64'
);

async function launchOnce(
	reduced: boolean,
	onLaunch: (app: ElectronApplication) => void,
	images = false,
	available = true
) {
	const tmp = path.join(os.tmpdir(), `ani-gui-reduced-motion-${process.pid}-${Date.now()}`);
	fs.mkdirSync(tmp, { recursive: true });
	const app = await launchPackagedApp({
		...process.env,
		XDG_STATE_HOME: path.join(tmp, 'state'),
		XDG_CONFIG_HOME: path.join(tmp, 'config'),
		XDG_CACHE_HOME: path.join(tmp, 'cache'),
		XDG_DATA_HOME: path.join(tmp, 'data'),
		ANI_GUI_UNATTENDED: '1'
	}, { profile: tmp });
	onLaunch(app);
	const page = await appWindow(app);

	let rows = [...history];
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const method = r.request().method();
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });

		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') return j(defaultSettings);
		// The hero's pick is the backend's own, made from the stubbed list.
		if (p === '/api/home/hero') return r.continue();
		if (p === '/api/kitsu/trending-anilist') return j(trending);
		if (p === '/api/kitsu/top-rated') return j(topRated);
		if (p.startsWith('/api/image')) {
			return images
				? answer(r, { status: 200, contentType: 'image/png', body: PIXEL })
				: answer(r, { status: 503 });
		}
		if (p === '/api/history') return j(rows);
		if (p === '/api/history/card-lines') return j(cardLinesAnswer(r.request().postDataJSON()));
		if (p.startsWith('/api/history/') && method === 'DELETE') {
			const id = decodeURIComponent(p.split('/')[3] ?? '');
			rows = rows.filter((row) => row.id !== id);
			return answer(r, { status: 204 });
		}
		if (p === '/api/watched-at') {
			return j(Object.fromEntries(rows.map((row) => [row.id, 1_700_000_000])));
		}
		if (p.startsWith('/api/allmanga-kitsu-map/')) {
			return j(p.includes(history[0].id) ? continueKitsuMatch.id : null);
		}
		if (p.startsWith('/api/kitsu/anime/')) return j(continueKitsuMatch);
		if (p.startsWith('/api/kitsu/episodes/')) return j(episodes);
		if (p.startsWith('/api/title-match')) return j(null);
		if (p === '/api/kitsu/search') return j([]);
		if (p === '/api/availability') {
			return j({ available, episode_count: 12, extra_episodes: [] });
		}
		if (p === '/api/play/stream') {
			return answer(r, {
				status: 200,
				contentType: 'text/event-stream',
				body: `event: done\ndata: ${JSON.stringify({
					session_id: 'test-session',
					upstream_url: 'about:blank',
					referer: '',
					subtitle_url: null,
					episode: Number(u.searchParams.get('episode')),
					media_kind: 'Hls'
				})}\n\n`
			});
		}
		// The backend answers skip times with a list, empty when it knows
		// none; the page reads it as one once the length is known.
		if (p.startsWith('/api/aniskip/')) return j([]);
		return j(null);
	});

	// The emulation outlives navigations on this page, so the app's
	// fresh load below — and the one reading of the preference it makes
	// at start — sees reduced motion from its first frame.
	await page.emulateMedia({ reducedMotion: reduced ? 'reduce' : 'no-preference' });

	// Bounce through about:blank for a fresh mount whose every request
	// flows through the handler above (see home-continue.spec.ts).
	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

async function launch(reduced = true, images = false, available = true) {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce(
				reduced,
				(app) => {
					pending = app;
				},
				images,
				available
			);
			pending = null;
			return launched;
		},
		{
			cleanup: async () => {
				const dead = pending;
				pending = null;
				if (dead) {
					await stopDeadApp(dead);
				}
			}
		}
	);
}

/** Everything on the page that is moving right now, described. */
function moving(page: Page): Promise<string[]> {
	return page.evaluate(() =>
		document
			.getAnimations()
			.filter((a) => {
				if (a.playState !== 'running') return false;
				const timing = a.effect?.getComputedTiming();
				const active = Number(timing?.activeDuration ?? 0);
				return active > 0;
			})
			.map((a) => {
				const target = (a.effect as KeyframeEffect | null)?.target as Element | null;
				const name =
					(a as unknown as { animationName?: string }).animationName ??
					(a as unknown as { transitionProperty?: string }).transitionProperty ??
					a.constructor.name;
				const cls = target?.getAttribute('class') ?? '';
				return `${a.constructor.name} ${name} on ${target?.tagName.toLowerCase()}.${cls}`;
			})
	);
}

/** A row action's label opacity, and whether the button already spans
 *  the slot that reserves its open width — read in one frame, with no
 *  waiting, so a label still easing in reads as less than 1. */
function openState(button: Locator) {
	return button.evaluate((el) => {
		const label = el.querySelector('.row-action-label') as Element;
		const slot = el.parentElement as Element;
		return {
			label: getComputedStyle(label).opacity,
			fullWidth:
				Math.abs(el.getBoundingClientRect().width - slot.getBoundingClientRect().width) < 0.5
		};
	});
}

/** Samples the page through `ms`: motion can start a frame after the
 *  step that caused it. */
async function expectStill(page: Page, step: string, ms = 600) {
	const deadline = Date.now() + ms;
	do {
		expect(await moving(page), `moving after: ${step}`).toEqual([]);
		await page.waitForTimeout(50);
	} while (Date.now() < deadline);
}

test('Home, a deleted Continue Watching card and a show’s page stand still', async () => {
	const { app, page } = await launch();
	try {
		expect(
			await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
		).toBe(true);

		await expect(page.getByText(/top rated/i).first()).toBeVisible({ timeout: 15_000 });
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toBeVisible({ timeout: 10_000 });
		await expectStill(page, 'Home loaded');

		const hero = page.locator('section.hero');
		await hero.hover();
		await expectStill(page, 'hovering the hero');

		// The row's header action rests as an icon and opens into its
		// labelled pill on hover. Under reduced motion it opens at once:
		// the label is fully on show the moment the pointer arrives, and
		// the pill is already at the width its slot holds for it.
		// The action sits in the row's header, outside the scroller that
		// carries the region's name, so it is found through the row.
		const clear = page
			.locator('section.strip', { has: strip })
			.getByRole('button', { name: 'Clear history' });
		await clear.hover();
		expect(await openState(clear)).toEqual({ label: '1', fullWidth: true });
		await expectStill(page, 'hovering a row’s header action');

		// The card last: its delete chip takes the pointer only while the
		// card is hovered, and the delete below clicks it.
		await card.hover();
		await expectStill(page, 'hovering a Continue Watching card');

		// Delete the card the way a user does: its chip, then the dialog.
		await page.getByRole('button', { name: 'Remove Continue Test Show from history' }).click();
		const confirm = page.getByRole('button', { name: 'Remove', exact: true });
		await expect(confirm).toBeVisible();
		await expectStill(page, 'opening the delete confirmation', 300);
		await confirm.click();
		await expect(card).toHaveCount(0, { timeout: 5_000 });
		await expectStill(page, 'deleting a Continue Watching card');

		// A show's page, from a Top Rated card.
		await page
			.getByRole('region', { name: /top rated/i })
			.getByRole('link')
			.first()
			.click();
		await expect(page.locator('li[data-ep-num="12"]')).toBeVisible({ timeout: 10_000 });
		await expectStill(page, 'a show’s page loaded');

		await page.mouse.move(640, 400);
		await page.mouse.wheel(0, 400);
		await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
		await expectStill(page, 'scrolling a show’s page');
	} finally {
		await stopApp(app);
	}
});

test('a Continue Watching card that has landed shows its artwork and text', async () => {
	// The card's artwork, number, scrim and text fade in with keyframes
	// that start from transparent. With the animations taken off, what
	// shows is each element's own style, which must be the visible one:
	// a reveal that only an animation finishes would leave the card
	// blank. One card lands on its image (served here), the other,
	// matched to nothing, on its initials.
	const { app, page } = await launch(true, true);
	try {
		const strip = page.getByRole('region', { name: /continue watching/i });
		const imageCard = strip.locator('.resume-poster[data-look="image"]');
		const initialsCard = strip.locator('.resume-poster[data-look="placeholder"]');
		await expect(imageCard.locator('img[data-revealed]')).toHaveCount(1, { timeout: 15_000 });
		await expect(initialsCard).toHaveCount(1, { timeout: 10_000 });
		await expectStill(page, 'Continue Watching landed');

		const seen = await page.evaluate(() => {
			const out: { what: string; opacity: string; visibility: string; display: string }[] = [];
			const note = (what: string, el: Element, pseudo?: string) => {
				const cs = getComputedStyle(el, pseudo);
				out.push({ what, opacity: cs.opacity, visibility: cs.visibility, display: cs.display });
			};
			const strip = document.querySelector('.resume-poster')?.closest('section') ?? document;
			for (const poster of strip.querySelectorAll('.resume-poster:not([data-look="pending"])')) {
				const kind = poster.getAttribute('data-look');
				note(`${kind} scrim`, poster, '::after');
				for (const sel of ['img', '.resume-poster-placeholder', '.resume-ep-tag']) {
					const el = poster.querySelector(sel);
					if (el) note(`${kind} ${sel}`, el);
				}
				const body = poster.parentElement?.querySelector('.resume-body');
				if (body) note(`${kind} .resume-body`, body);
			}
			return out;
		});
		const kinds = seen.map((s) => s.what);
		for (const required of [
			'image img',
			'image .resume-ep-tag',
			'image scrim',
			'image .resume-body',
			'placeholder .resume-poster-placeholder',
			'placeholder .resume-ep-tag',
			'placeholder scrim',
			'placeholder .resume-body'
		]) {
			expect(kinds, `a landed card shows its ${required}`).toContain(required);
		}
		for (const s of seen) {
			expect(Number(s.opacity), `${s.what} is not transparent`).toBeGreaterThan(0.5);
			expect(s.visibility, `${s.what} is visible`).toBe('visible');
			expect(s.display, `${s.what} is displayed`).not.toBe('none');
		}
	} finally {
		await stopApp(app);
	}
});

test('the player and its overlay stand still', async () => {
	const { app, page } = await launch();
	try {
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toContainText('6', { timeout: 15_000 });
		await card.click();

		await expect(page.locator('section.player-frame')).toBeVisible({ timeout: 10_000 });
		await expectStill(page, 'opening the player', 1_500);

		await page.locator('section.player-frame').hover();
		await expectStill(page, 'hovering the player');

		// Another episode from the strip under the player, which shows the
		// page of five holding the one playing (6).
		await page.locator('li[data-ep-num="7"] button').first().click();
		await expectStill(page, 'switching episodes', 1_000);
	} finally {
		await stopApp(app);
	}
});

/** Jumps to episode `n` with the episode field, waits for the other
 *  episodes to dim, puts the pointer on a second one, and reports how
 *  the first comes back when the spotlight ends: the opacity
 *  transitions running on it the frame after, by length, and its
 *  opacity then; and whether the second, dimmed, eased its hover lift
 *  (a transform transition ran on it). The spotlight lasts 3.2 s; one
 *  that has not ended 6 s after the pointer arrives is reported as
 *  such. */
async function spotlightEnds(page: Page, card: string, n: number) {
	// The first episode is not the one jumped to: how it dims, by the
	// length of each opacity transition it starts.
	await page
		.locator(`li[data-ep-num] ${card}`)
		.first()
		.evaluate((el) => {
			const dims: number[][] = [];
			(window as unknown as { __dims: number[][] }).__dims = dims;
			el.addEventListener('transitionrun', (e) => {
				if (e.target !== el || (e as TransitionEvent).propertyName !== 'opacity') return;
				dims.push(
					el
						.getAnimations()
						.filter(
							(a): a is CSSTransition =>
								a instanceof CSSTransition && a.transitionProperty === 'opacity'
						)
						.map((a) => Number(a.effect?.getComputedTiming().duration))
				);
			});
		});
	await page.locator('input.jump-input').first().fill(String(n));
	await page.locator('.ep-jump-go').first().click();
	const other = page.locator(`li[data-ep-num]:not(.ep-highlight) ${card}`).first();
	await expect(page.locator('li.ep-highlight')).toHaveCount(1);
	await expect
		.poll(() => other.evaluate((el) => getComputedStyle(el).opacity), {
			message: 'the other episodes dim while the spotlight lasts'
		})
		.toBe('0.35');
	const hovered = page.locator(`li[data-ep-num]:not(.ep-highlight) ${card}`).nth(1);
	await hovered.evaluate((el) => {
		const runs: string[] = [];
		(window as unknown as { __runs: string[] }).__runs = runs;
		el.addEventListener('transitionrun', (e) => {
			if (e.target === el) runs.push((e as TransitionEvent).propertyName);
		});
	});
	await hovered.hover();
	const ended = await other.evaluate(
		(el) =>
			new Promise<{ fades: number[]; opacity: number } | string>((resolve) => {
				const fades = () =>
					el
						.getAnimations()
						.filter(
							(a): a is CSSTransition =>
								a instanceof CSSTransition && a.transitionProperty === 'opacity'
						)
						.map((a) => Number(a.effect?.getComputedTiming().duration));
				const lit = document.querySelector('li.ep-highlight');
				if (!lit) return resolve('the spotlight ended before it was watched');
				const cap = setTimeout(() => {
					watch.disconnect();
					resolve('the spotlight had not ended 6 s after the pointer arrived');
				}, 6_000);
				const watch = new MutationObserver(() => {
					if (lit.isConnected && lit.classList.contains('ep-highlight')) return;
					watch.disconnect();
					clearTimeout(cap);
					requestAnimationFrame(() =>
						resolve({ fades: fades(), opacity: Number(getComputedStyle(el).opacity) })
					);
				});
				watch.observe(lit, { attributes: true, attributeFilter: ['class'] });
			})
	);
	if (typeof ended === 'string') throw new Error(ended);
	const { runs, dims } = await page.evaluate(() => {
		const w = window as unknown as { __runs: string[]; __dims: number[][] };
		return { runs: w.__runs, dims: w.__dims };
	});
	return { ...ended, lifted: runs.includes('transform'), dimmedIn: dims[0] ?? [] };
}

test('with motion on, the other episodes fade back in as a spotlight ends', async () => {
	// Two spotlights of 3.2 s each, after a launch that may be retried.
	test.setTimeout(60_000);
	const { app, page } = await launch(false);
	try {
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toContainText('6', { timeout: 15_000 });
		await card.click();
		await expect(page.locator('section.player-frame')).toBeVisible({ timeout: 10_000 });
		// The strip under the player shows the page of five holding 6.
		await expect(page.locator('li[data-ep-num="8"] .ep-card')).toBeVisible({ timeout: 10_000 });
		const player = await spotlightEnds(page, '.ep-card', 8);
		expect.soft(player.dimmedIn, 'on the player, the other episodes dim quickly').toEqual([400]);
		expect.soft(player.fades, 'on the player, the other episodes fade back in').toEqual([1400]);
		expect.soft(player.opacity, 'on the player, a frame in they are still fading').toBeLessThan(1);
		expect.soft(player.lifted, 'on the player, a dimmed episode eases its hover lift').toBe(true);

		// The show's page, as a press on its link opens it.
		await page.evaluate((to) => {
			const a = document.createElement('a');
			a.href = to;
			document.body.appendChild(a);
			a.click();
			a.remove();
		}, `/anime/${continueKitsuMatch.id}`);
		await expect(page.locator('li[data-ep-num="12"] .ep-tile')).toBeVisible({ timeout: 10_000 });
		const show = await spotlightEnds(page, '.ep-tile', 3);
		expect.soft(show.dimmedIn, "on a show's page, the other episodes dim quickly").toEqual([400]);
		expect.soft(show.fades, "on a show's page, the other episodes fade back in").toEqual([1400]);
		expect.soft(show.opacity, "on a show's page, a frame in they are still fading").toBeLessThan(1);
		expect.soft(show.lifted, "on a show's page, a dimmed episode eases its hover lift").toBe(true);
	} finally {
		await stopApp(app);
	}
});

test('with motion on, a card a switch disables greys and comes back at once', async () => {
	const { app, page } = await launch(false);
	try {
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toContainText('6', { timeout: 15_000 });
		await card.click();
		await expect(page.locator('section.player-frame')).toBeVisible({ timeout: 10_000 });
		const watched = page.locator('li[data-ep-num="9"] .ep-card');
		await expect(watched).toBeEnabled({ timeout: 10_000 });
		// While a switch is in flight the other cards are disabled, and a
		// disabled card shows at half opacity. Each time the watched card
		// turns disabled or back, the opacity transitions it starts.
		await watched.evaluate((el) => {
			const seen: { disabled: boolean; fades: number[] }[] = [];
			(window as unknown as { __seen: typeof seen }).__seen = seen;
			new MutationObserver(() =>
				seen.push({
					disabled: (el as HTMLButtonElement).disabled,
					fades: el
						.getAnimations()
						.filter(
							(a): a is CSSTransition =>
								a instanceof CSSTransition && a.transitionProperty === 'opacity'
						)
						.map((a) => Number(a.effect?.getComputedTiming().duration))
				})
			).observe(el, { attributes: true, attributeFilter: ['disabled'] });
		});
		const seen = () =>
			page.evaluate(
				() => (window as unknown as { __seen: { disabled: boolean; fades: number[] }[] }).__seen
			);
		await page.locator('li[data-ep-num="7"] button').first().click();
		await expect
			.poll(
				async () => {
					const s = await seen();
					return s.some((e) => e.disabled) && s.at(-1)?.disabled === false;
				},
				{ message: 'the switch disables the watched card and gives it back' }
			)
			.toBe(true);
		for (const e of await seen()) {
			expect(
				e.fades,
				`turning ${e.disabled ? 'disabled' : 'back'}, the card does not fade`
			).toEqual([]);
		}
	} finally {
		await stopApp(app);
	}
});

/** Jumps to episode `n` and reads, while the spotlight lasts, how
 *  opaque another episode is drawn: its opacity times its filter's. */
async function drawnInSpotlight(page: Page, card: string, n: number) {
	await page.locator('input.jump-input').first().fill(String(n));
	await page.locator('.ep-jump-go').first().click();
	await expect(page.locator('li.ep-highlight')).toHaveCount(1);
	const drawn = await page
		.locator(`li[data-ep-num]:not(.ep-highlight) ${card}`)
		.first()
		.evaluate((el) => {
			if (!document.querySelector('li.ep-highlight')) return null;
			const css = getComputedStyle(el);
			const filtered = /opacity\(([\d.]+)\)/.exec(css.filter);
			return Number(css.opacity) * (filtered ? Number(filtered[1]) : 1);
		});
	if (drawn === null) throw new Error('the spotlight ended before the episode was read');
	return drawn;
}

test('under reduced motion an episode that cannot be played stays dimmed through a spotlight', async () => {
	const { app, page } = await launch(true, false, false);
	try {
		// The player first: Continue Watching opens it on episode 6, and
		// its strip shows 6 to 10.
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toContainText('6', { timeout: 15_000 });
		await card.click();
		await expect(page.locator('li[data-ep-num="9"] .ep-card')).toBeDisabled({ timeout: 10_000 });
		expect
			.soft(
				await drawnInSpotlight(page, '.ep-card', 8),
				'on the player, the episode is drawn dimmed'
			)
			.toBeLessThan(1);

		await page.evaluate((to) => {
			const a = document.createElement('a');
			a.href = to;
			document.body.appendChild(a);
			a.click();
			a.remove();
		}, `/anime/${continueKitsuMatch.id}`);
		await expect(page.locator('li[data-ep-num="12"] .ep-tile.ep-tile-disabled')).toBeVisible({
			timeout: 10_000
		});
		expect
			.soft(
				await drawnInSpotlight(page, '.ep-tile', 3),
				"on a show's page, the episode is drawn dimmed"
			)
			.toBeLessThan(1);
	} finally {
		await stopApp(app);
	}
});

test('with motion on, the same hover and delete do move', async () => {
	const { app, page } = await launch(false);
	try {
		expect(
			await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)
		).toBe(false);
		const strip = page.getByRole('region', { name: /continue watching/i });
		const card = strip.locator('button.resume-card', { hasText: 'Continue Test Show' });
		await expect(card).toBeVisible({ timeout: 15_000 });

		// With motion on, the row's header action eases open on hover.
		await page
			.locator('section.strip', { has: strip })
			.getByRole('button', { name: 'Clear history' })
			.hover();
		const opening: string[] = [];
		const until = Date.now() + 600;
		while (Date.now() < until && opening.length === 0) {
			opening.push(...(await moving(page)).filter((m) => m.includes('row-action')));
			await page.waitForTimeout(20);
		}
		expect(opening.length, 'the row action eases open').toBeGreaterThan(0);
		// It closes once the pointer leaves; the delete below must find
		// motion of its own, not the action's closing.
		await page.mouse.move(0, 0);
		await expect.poll(() => moving(page)).toEqual([]);

		// With motion on the hovered card lifts while the pointer arrives,
		// and its poster passes over the chip mid-lift; the chip is
		// clicked directly, since the motion under test is the delete's.
		await page
			.getByRole('button', { name: 'Remove Continue Test Show from history' })
			.dispatchEvent('click');
		await page.getByRole('button', { name: 'Remove', exact: true }).click();
		const seen: string[] = [];
		const deadline = Date.now() + 600;
		while (Date.now() < deadline && seen.length === 0) {
			seen.push(...(await moving(page)));
			await page.waitForTimeout(20);
		}
		expect(seen.length).toBeGreaterThan(0);
	} finally {
		await stopApp(app);
	}
});
