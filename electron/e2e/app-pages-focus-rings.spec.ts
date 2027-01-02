/**
 * Focus rings on the app's pages: Home, a show's page, Settings and a
 * search's results walked at every window size, with the video sources
 * switched off and on (Settings then lists the sources), the episode
 * field on a show's page, the About and Account pages, and the four
 * pages again in a forced-colours theme. What each walk reads and
 * requires is described in focus-rings.ts, which holds the walks; the
 * other walks run from franchise-, home- and player-focus-rings.spec.ts.
 */
import { existsSync } from 'node:fs';
import { expect, test } from './policy-guard';
import { topRated } from './fixtures/kitsu';
import { packagedBinary, stopApp } from './launch';
import { SWITCH_STATES } from './flags-file';
import {
	type Stop,
	assertFieldEdge,
	assertForced,
	assertHovered,
	assertJumpedRing,
	assertStops,
	clearViewport,
	forcedColours,
	launch,
	pagesOf,
	shoot,
	sizeViewport,
	views,
	walk
} from './focus-rings';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

for (const { on, label } of SWITCH_STATES) {
	test(`every focus ring is drawn once and whole${label}`, () => everyRing(on));
}

async function everyRing(on: boolean) {
	test.setTimeout(240_000);
	const testInfo = test.info();
	const { app, page } = await launch(on);
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(page.locator('.winctl-btn')).toHaveCount(3, {
			timeout: 15_000
		});
		const pages = pagesOf(page, on);
		for (const maximized of [false, true]) {
			await app.evaluate(({ BrowserWindow }, max) => {
				const win = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.isVisible());
				if (max) win?.maximize();
				else win?.unmaximize();
			}, maximized);
			// The button the window shows for its state: Restore when
			// maximized. A display with no window manager (CI's Xvfb) cannot
			// maximize, and that pass is then said, not walked.
			const state = page.locator('.winctl-btn').nth(1);
			const label = maximized ? /restore/i : /maximize/i;
			const reached = await expect
				.poll(() => state.getAttribute('aria-label'), { timeout: 5_000 })
				.toMatch(label)
				.then(() => true)
				.catch(() => false);
			if (!reached) {
				testInfo.annotations.push({
					type: 'skipped',
					description: `the window could not be ${maximized ? 'maximized' : 'restored'} here`
				});
				continue;
			}
			// Maximized, the page is laid out at the window's own size, with
			// no size set from DevTools.
			const sizes = maximized ? [{ label: 'own-size', width: 0, height: 0 }] : views;
			for (const view of sizes) {
				if (maximized) await clearViewport(page);
				else await sizeViewport(page, view.width, view.height);
				testInfo.annotations.push({
					type: 'topbar',
					description: `${view.label}${maximized ? ', maximized' : ''}: ${await page.evaluate(
						() =>
							`window ${window.innerWidth}x${window.innerHeight}, topbar ${document.querySelector('.topbar')?.getBoundingClientRect().height}px`
					)}`
				});
				for (const p of pages) {
					await page.locator('a.brand').click();
					await p.go();
					// Settled: the route's content is on show, so the focus reset
					// a navigation makes has happened, and two frames have drawn.
					await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
					await page.evaluate(
						() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
					);
					const at = `${p.label}, ${view.label}${maximized ? ', maximized' : ''}`;
					for (const key of ['Tab', 'Shift+Tab'] as const) {
						// At the desktop size the walk forward also rests the
						// mouse on every stop: a hover style must not replace
						// or double the ring.
						const hovered: Stop[] = [];
						const covered: string[] = [];
						const underMouse = !maximized && view.label === 'desktop' && key === 'Tab';
						const stops = await walk(page, key, {
							selectors: p.need,
							hovered: underMouse ? hovered : undefined,
							covered: underMouse ? covered : undefined
						});
						testInfo.annotations.push({
							type: 'stops',
							description: `${at}, ${key}: ${stops.map((s) => s.name).join(' | ')}`
						});
						assertStops(stops, `${at}, ${key}`, p.required, p.need);
						if (underMouse) {
							assertHovered(hovered, `${at}, under the mouse`);
							expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
						}
					}
					if (p.label === 'home') await shoot(page, `${view.label}${maximized ? '-max' : ''}`);
				}
			}
		}
	} finally {
		await stopApp(app);
	}
}

test("the episode field on a show's page marks focus with the app's ring alone", async () => {
	test.setTimeout(120_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		await page.locator(`a[href$="/anime/${topRated[0].id}"]`).first().click();
		await expect.poll(() => page.url()).toContain(`/anime/${topRated[0].id}`);
		await expect(page.locator('input.jump-input').first()).toBeVisible({ timeout: 15_000 });
		await assertFieldEdge(page, "a show's page");
		await assertJumpedRing(page, "a show's page", '.ep-tile', null);
	} finally {
		await stopApp(app);
	}
});

test('the rings on the About and Account pages are drawn once and whole', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		const pages = [
			{
				label: 'about',
				need: ['.donate-address', '.license-link'],
				go: async () => {
					await page.locator('a.rail-foot').click();
					await expect.poll(() => page.url()).toContain('/about');
					await expect(page.locator('.license-link').first()).toBeVisible({ timeout: 15_000 });
				}
			},
			{
				label: 'account',
				need: ['.btn'],
				go: async () => {
					await page.locator('a.nav-link[href$="/account"]').click();
					await expect.poll(() => page.url()).toContain('/account');
					await expect(page.locator('button.btn').first()).toBeVisible({ timeout: 15_000 });
				}
			}
		] as const;
		for (const p of pages) {
			await page.locator('a.brand').click();
			await p.go();
			await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
			await page.evaluate(
				() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
			);
			for (const forced of [false, true]) {
				await forcedColours(page, forced);
				for (const key of ['Tab', 'Shift+Tab'] as const) {
					const at = `${p.label}${forced ? ', forced colours' : ''}, ${key}`;
					const stops = await walk(page, key, { selectors: p.need });
					if (forced) assertForced(stops, at, ['brand', 'rail-foot'], p.need);
					else assertStops(stops, at, ['brand', 'rail-foot'], p.need);
				}
			}
			await forcedColours(page, false);
		}
	} finally {
		await stopApp(app);
	}
});

test('in a forced-colours theme every focused control draws an outline', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch();
	try {
		// A contrast theme (Windows) drops every box shadow, so a ring
		// drawn only as a shadow is not there; an outline is kept.
		await forcedColours(page, true);
		await sizeViewport(page, 1440, 900);
		for (const p of pagesOf(page)) {
			await page.locator('a.brand').click();
			await p.go();
			await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `${p.label}, forced colours, ${key}`;
				assertForced(await walk(page, key, { selectors: p.need }), at, p.required, p.need);
			}
		}
	} finally {
		await stopApp(app);
	}
});
