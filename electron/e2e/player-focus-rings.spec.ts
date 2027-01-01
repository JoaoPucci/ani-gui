/**
 * Focus rings on the player and on what a failed play shows: the skip
 * button and its guess note, the Up next card in each of its forms, the
 * overlays of a failed resume and a failed play and the player's error;
 * the same test also walks the search page's paging button. What each
 * walk reads and requires is described in focus-rings.ts, which holds
 * the walks; the other walks run from app-pages-, franchise- and
 * home-focus-rings.spec.ts.
 */
import { existsSync } from 'node:fs';
import { expect, test } from './policy-guard';
import { continueKitsuMatch, topRated } from './fixtures/kitsu';
import { cardLinesAnswer, packagedBinary, stopApp } from './launch';
import { answer } from './stubs';
import {
	assertForced,
	assertStops,
	continueEpisodes,
	forcedColours,
	guessedHistory,
	launch,
	manyTopRated,
	mediaServer,
	remount,
	sizeViewport,
	upNextForms,
	walk,
	walkPlayer,
	walkUpNext
} from './focus-rings';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

test("the rings on the player's skip button and its guess note are drawn once and whole", async () => {
	test.setTimeout(180_000);
	const media = await mediaServer();
	try {
		await walkPlayer(media.origin);
	} finally {
		media.close();
	}
});

test("the rings on the player's Up next card are drawn once and whole", async () => {
	test.setTimeout(300_000);
	const media = await mediaServer();
	try {
		for (const form of upNextForms) await walkUpNext(media.origin, form);
	} finally {
		media.close();
	}
});

test("the rings on a failed resume's and a failed play's overlay, the player's error and the search page's paging button are drawn once and whole", async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		const both = async (label: string, needs: readonly string[], least: number, fresh: boolean) => {
			for (const forced of [false, true]) {
				await forcedColours(page, forced);
				for (const key of ['Tab', 'Shift+Tab'] as const) {
					const at = `${label}${forced ? ', forced colours' : ''}, ${key}`;
					const stops = await walk(page, key, { selectors: needs, fresh });
					if (forced) assertForced(stops, at, [], needs, least);
					else assertStops(stops, at, [], needs, least);
				}
			}
			await forcedColours(page, false);
		};
		const toShow = async () => {
			await page.locator('a.brand').click();
			await page.locator(`a[href$="/anime/${topRated[0].id}"]`).first().click();
			await expect.poll(() => page.url()).toContain(`/anime/${topRated[0].id}`);
			await expect(page.locator('button.ep-tile').first()).toBeVisible({ timeout: 15_000 });
		};

		// A resume the launch's stubs refuse: Home says so in an overlay
		// which, the card being a guess, offers the pick beside its
		// dismiss. Opened from the keyboard, so its focus is the
		// keyboard's.
		await page.route('**/api/**', async (r) => {
			const p = new URL(r.request().url()).pathname;
			const j = (body: unknown) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (p === '/api/history') return j(guessedHistory);
			if (p === '/api/history/card-lines') {
				return j(cardLinesAnswer(r.request().postDataJSON()));
			}
			if (p === '/api/watched-at') return j({ [guessedHistory[0].id]: 1_700_000_000 });
			// A mapping no play stored: the card's show is a guess.
			if (p.endsWith('/played')) return j(null);
			if (p.startsWith('/api/allmanga-kitsu-map/')) return j(continueKitsuMatch.id);
			if (p === `/api/kitsu/anime/${continueKitsuMatch.id}`) return j(continueKitsuMatch);
			if (p === `/api/kitsu/episodes/${continueKitsuMatch.id}`) return j(continueEpisodes);
			if (p.startsWith('/api/title-match')) return j(null);
			if (p === '/api/history/link-verdict') return j({ offer: 'guess', kept: false });
			if (p === '/api/history/link-group') return j([guessedHistory[0].id]);
			return r.fallback();
		});
		await remount(page);
		const card = page.locator('button.resume-card').first();
		await expect(card).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.resume-link').first()).toBeVisible({ timeout: 15_000 });
		await card.focus();
		await page.keyboard.press('Enter');
		const failedNeeds = ['[role="alertdialog"] .pick', '[role="alertdialog"] .dismiss'];
		await expect(page.getByRole('alertdialog').locator('.pick')).toBeVisible({
			timeout: 30_000
		});
		await both("a failed resume's overlay", failedNeeds, 2, false);
		await page.keyboard.press('Escape');
		await expect(page.getByRole('alertdialog')).toBeHidden();

		// A play the launch's stubs refuse: the show's page says so in an
		// overlay, whose one button dismisses it.
		await toShow();
		await page.locator('button.ep-tile').first().focus();
		await page.keyboard.press('Enter');
		const overlay = page.getByRole('alertdialog');
		await expect(overlay.locator('.dismiss')).toBeVisible({ timeout: 30_000 });
		await page.keyboard.press('Tab');
		await both("a failed play's overlay", ['[role="alertdialog"] .dismiss'], 1, false);
		await page.keyboard.press('Escape');
		await expect(overlay).toBeHidden();

		// A play that resolves to a stream nothing serves: the player's
		// page comes up and says the stream failed, with its one action.
		await page.route('**/api/play/stream*', (r) =>
			answer(r, {
				status: 200,
				contentType: 'text/event-stream',
				body: `event: done\ndata: ${JSON.stringify({
					session_id: 'no-such-session',
					upstream_url: 'about:blank',
					referer: '',
					subtitle_url: null,
					episode: 1,
					media_kind: 'Hls'
				})}\n\n`
			})
		);
		await page.locator('button.ep-tile').first().click();
		await expect.poll(() => page.url(), { timeout: 30_000 }).toContain('/play/');
		await expect(page.locator('.player-error-action')).toBeVisible({ timeout: 60_000 });
		await both("the player's error", ['.player-error-action'], 4, true);

		// A search narrowed to one type loads its next page only when
		// asked: the button under the results.
		await page.route('**/api/kitsu/search/page*', (r) =>
			answer(r, {
				status: 200,
				contentType: 'application/json',
				body: JSON.stringify({ hits: manyTopRated, next_offset: manyTopRated.length })
			})
		);
		// Home first, and arrived: a search typed while the player's page
		// is still leaving is overtaken by that navigation.
		await page.locator('a.brand').click();
		await expect.poll(() => page.url()).not.toContain('/play/');
		await expect(page.locator('button.resume-card').first()).toBeVisible({ timeout: 15_000 });
		const input = page.locator('input[type="search"]').first();
		await input.fill('fullmetal');
		await input.press('Enter');
		await expect.poll(() => page.url()).toContain('/search');
		await expect(page.locator('a.card-link').first()).toBeVisible({ timeout: 15_000 });
		await page.locator('.chips[role="group"] .chip:not(.chip-clear)').first().click();
		await expect(page.locator('.folio-action')).toBeVisible({ timeout: 15_000 });
		await both('a search narrowed to a type', ['.folio-action'], 4, true);
	} finally {
		await stopApp(app);
	}
});
