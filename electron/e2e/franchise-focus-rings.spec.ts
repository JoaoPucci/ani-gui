/**
 * Focus rings on a show page's watch-order strip and the franchise page
 * it links to. What each walk reads and requires is described in
 * focus-rings.ts, which holds the walks; the other walks run from
 * app-pages-, home- and player-focus-rings.spec.ts.
 */
import { existsSync } from 'node:fs';
import { expect, test } from './policy-guard';
import { packagedBinary, stopApp } from './launch';
import { answer } from './stubs';
import {
	type Stop,
	assertForced,
	assertHovered,
	assertStops,
	buttonLook,
	forcedColours,
	franchiseAnswer,
	launch,
	remount,
	servePosters,
	sizeViewport,
	stripAnswer,
	stripShow,
	unreadShow,
	walk
} from './focus-rings';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

test("the rings on a show page's watch-order strip and its franchise page are drawn once and whole", async () => {
	test.setTimeout(300_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		await servePosters(page);
		await page.route('**/api/**', async (r) => {
			const p = new URL(r.request().url()).pathname;
			const j = (body: unknown) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (p === '/api/kitsu/top-rated') return j([stripShow]);
			if (p === `/api/kitsu/anime/${unreadShow.id}`) return j(unreadShow);
			if (p.startsWith('/api/kitsu/anime/')) return j(stripShow);
			if (p === `/api/watch-order/${stripShow.id}/show`) return j(stripAnswer);
			if (p === `/api/watch-order/${stripShow.id}/franchise`) return j(franchiseAnswer);
			if (p === `/api/watch-order/${unreadShow.id}/franchise`) return answer(r, { status: 503 });
			// The walk's first hop foretells the strip.
			if (p === `/api/kitsu/franchise/${stripShow.id}/first-hop`) return j({ signal: 'strip' });
			return r.fallback();
		});
		await remount(page);

		await page.locator(`a[href$="/anime/${stripShow.id}"]`).first().click();
		await expect.poll(() => page.url()).toContain(`/anime/${stripShow.id}`);
		await expect(page.locator('.trio .tile').first()).toBeVisible({
			timeout: 15_000
		});
		// The stack's posters have loaded.
		await expect(page.locator('.trio .stack .fan-card:not(.blank) img')).toHaveCount(3, {
			timeout: 15_000
		});
		await expect
			.poll(() =>
				page
					.locator('.trio .stack .fan-card img')
					.evaluateAll((imgs) => imgs.every((i) => (i as HTMLImageElement).naturalWidth > 0))
			)
			.toBe(true);
		// The show page's outline button, which the franchise page's retry
		// button is drawn as.
		const outline = await buttonLook(page, '.actions .btn-outline');
		const stripNeeds = ['.trio .tile', '.trio .chip', '.trio .stack'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the watch-order strip${forced ? ', forced colours' : ''}, ${key}`;
				const hovered: Stop[] = [];
				const covered: string[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: stripNeeds,
					hovered: underMouse ? hovered : undefined,
					covered: forced ? undefined : covered
				});
				if (forced) assertForced(stops, at, [], stripNeeds);
				else assertStops(stops, at, [], stripNeeds);
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
				expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
			}
		}
		await forcedColours(page, false);

		// The franchise page, from the strip's poster stack.
		await page.locator('.trio .stack').click();
		await expect.poll(() => page.url()).toContain(`/anime/${stripShow.id}/franchise`);
		// The page's own rows, which are links. The placeholder drawn while
		// the answer is being read has rows of that class too, and they are
		// not the page landing.
		await expect(page.locator('a.story-row').first()).toBeVisible({
			timeout: 15_000
		});
		// The row being watched sits between others, its fill under the
		// ring of the row above it.
		await expect(page.locator('li.here + li .story-row')).toHaveCount(1);
		await expect(page.locator('li:has(+ li.here) .story-row')).toHaveCount(1);
		const franchiseNeeds = ['.story-row', '.btn-glass'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the franchise page${forced ? ', forced colours' : ''}, ${key}`;
				const hovered: Stop[] = [];
				const covered: string[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: franchiseNeeds,
					hovered: underMouse ? hovered : undefined,
					covered: forced ? undefined : covered
				});
				if (forced) assertForced(stops, at, [], franchiseNeeds);
				else assertStops(stops, at, [], franchiseNeeds);
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
				expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
			}
		}
		await forcedColours(page, false);

		// A franchise page that could not be read offers to try again, with
		// the app's outline button.
		const url = new URL(page.url());
		url.pathname = url.pathname.replace(`/anime/${stripShow.id}/`, `/anime/${unreadShow.id}/`);
		await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
		const retry = page.locator('.failed .btn-outline');
		await expect(retry).toBeVisible({ timeout: 15_000 });
		expect
			.soft(await buttonLook(page, '.failed .btn-outline'), 'the retry button')
			.toEqual(outline);
		const retryNeeds = ['.failed .btn-outline'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			const at = `the franchise page, unread${forced ? ', forced colours' : ''}`;
			const hovered: Stop[] = [];
			const stops = await walk(page, 'Tab', {
				selectors: retryNeeds,
				hovered: forced ? undefined : hovered
			});
			if (forced) assertForced(stops, at, [], retryNeeds);
			else {
				assertStops(stops, at, [], retryNeeds);
				assertHovered(hovered, `${at}, under the mouse`);
			}
		}
	} finally {
		await stopApp(app);
	}
});
