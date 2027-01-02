/**
 * Focus rings on Home's states and what opens from them: Continue
 * Watching with its link dialog, a toast and the update badge, the
 * update and download dialogs, a show's page with the download bar and
 * the download list, a Continue Watching card that moved on to the next
 * entry, and the hero with nothing to feature and with trending
 * unanswered. What each walk reads and requires is described in
 * focus-rings.ts, which holds the walks; the other walks run from
 * app-pages-, franchise- and player-focus-rings.spec.ts.
 */
import { type Page } from '@playwright/test';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test } from './policy-guard';
import { continueKitsuMatch, topRated } from './fixtures/kitsu';
import { cardLinesAnswer, packagedBinary, stopApp } from './launch';
import { answer } from './stubs';
import {
	type Stop,
	assertForced,
	assertHovered,
	assertStops,
	continueEpisodes,
	finaleShow,
	forcedColours,
	guessedHistory,
	launch,
	manyTopRated,
	message,
	remount,
	silentStreams,
	sizeViewport,
	walk
} from './focus-rings';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

test('the rings on Continue Watching, its link dialog, a toast, the update badge and the download bar are drawn once and whole', async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		// A sign-in the keyring holds that ran out with no way to renew
		// it: the app pins a toast that offers to sign in again.
		await app.evaluate(({ ipcMain }) => {
			ipcMain.removeHandler('ani-gui:account:get-token');
			ipcMain.handle('ani-gui:account:get-token', (_e, provider: string) =>
				provider === 'anilist'
					? {
							ok: true,
							payload: {
								access_token: 'expired',
								refresh_token: null,
								expires_at_epoch_s: 1,
								user_id: '1',
								username: 'tester',
								avatar_url: null
							}
						}
					: { ok: false, kind: 'not_found' }
			);
		});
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
			if (p === '/api/history/link-candidates') {
				return j(manyTopRated.slice(0, 6).map((ref) => ({ ref, current: false, warnings: [] })));
			}
			if (p.startsWith('/api/update-check')) {
				return j({
					tag: 'v99.0.0',
					name: 'v99.0.0',
					url: 'https://github.com/JoaoPucci/ani-gui/releases/tag/v99.0.0',
					publishedAt: '2026-01-01T00:00:00Z',
					body: 'Notes on the release.'
				});
			}
			// Every download request is stubbed: nothing is written there.
			if (p === '/api/download/default-dir') {
				return j(path.join(os.tmpdir(), 'ani-gui-e2e-downloads'));
			}
			return r.fallback();
		});
		await remount(page);
		await silentStreams(page);

		const resume = page.locator('.resume-link').first();
		await expect(resume).toBeVisible({ timeout: 15_000 });
		await expect(page.locator('.update-badge')).toBeVisible({
			timeout: 15_000
		});
		await expect(page.locator('.toast .action')).toBeVisible({
			timeout: 15_000
		});
		await page.evaluate(
			() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
		);
		const homeNeeds = [
			'.resume-link',
			'.resume-delete',
			'.update-badge',
			'.toast .action',
			'.toast .dismiss'
		];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `home with Continue Watching${forced ? ', forced colours' : ''}, ${key}`;
				// Forward, the walk also rests the mouse on every stop.
				const hovered: Stop[] = [];
				const covered: string[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: homeNeeds,
					hovered: underMouse ? hovered : undefined,
					covered: forced ? undefined : covered
				});
				if (forced) assertForced(stops, at, ['brand'], homeNeeds);
				else assertStops(stops, at, ['brand'], homeNeeds);
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
				expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
			}
		}
		await forcedColours(page, false);

		// The update dialog, opened from the badge: its notes, which
		// scroll and so take a tab stop, and its two buttons.
		await page.locator('.update-badge').focus();
		await page.keyboard.press('Enter');
		const updates = page.getByRole('dialog');
		await expect(updates.locator('.dlg-btn').first()).toBeVisible({ timeout: 15_000 });
		const updateNeeds = ['.update-dialog-body', '.dlg-btn', '.dlg-btn-primary'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the update dialog${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, { selectors: updateNeeds, fresh: false });
				if (forced) assertForced(stops, at, [], updateNeeds, 3);
				else assertStops(stops, at, [], updateNeeds, 3);
			}
		}
		await forcedColours(page, false);
		await page.keyboard.press('Escape');
		await expect(updates).toBeHidden();

		// The link dialog, opened from the card's pill.
		await resume.focus();
		await page.keyboard.press('Enter');
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		await expect(dialog.locator('.ls-row').first()).toBeVisible({
			timeout: 15_000
		});
		await page.keyboard.press('Tab');
		await page.keyboard.press('Shift+Tab');
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the link dialog${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, {
					selectors: ['.ls-row'],
					fresh: false
				});
				if (forced) assertForced(stops, at, [], ['.ls-row']);
				else assertStops(stops, at, [], ['.ls-row']);
			}
		}
		await forcedColours(page, false);
		await page.keyboard.press('Escape');
		await expect(dialog).toBeHidden();

		// A download in flight shows the bar along the window's bottom.
		await page.locator(`a[href$="/anime/${topRated[0].id}"]`).first().click();
		await expect.poll(() => page.url()).toContain(`/anime/${topRated[0].id}`);
		const download = page.getByRole('button', {
			name: message('detail', 'download_button'),
			exact: true
		});
		await expect(download).toBeEnabled({ timeout: 15_000 });
		await download.click();
		const dlDialog = page.getByRole('dialog');
		await expect(dlDialog).toBeVisible();
		// The download dialog's fields, before it is confirmed.
		await expect(dlDialog.locator('.dl-input').first()).toBeVisible({ timeout: 15_000 });
		// The mouse opened it: a key press makes the focus the keyboard's.
		await page.keyboard.press('Tab');
		await page.keyboard.press('Shift+Tab');
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the download dialog${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, { selectors: ['.dl-input'], fresh: false });
				if (forced) assertForced(stops, at, [], ['.dl-input'], 2);
				else assertStops(stops, at, [], ['.dl-input'], 2);
			}
		}
		await forcedColours(page, false);
		// A range whose first episode is none: the field is marked wrong.
		const modes = dlDialog.locator('.dl-mode-btn');
		await modes.nth(1).click();
		// Range asks for the range it opens on and writes it into the
		// fields when the answer lands, its row busy until then. Waiting
		// for that first, the fill types over a settled range and the
		// case checks what it is for. A range landing between focus and
		// the first keystroke (mid-fill) is download-range-focus.spec.ts's
		// case.
		await expect(dlDialog.locator('.dl-row-eps:not([aria-busy])')).toBeVisible();
		await dlDialog.locator('.dl-input-num').first().fill('0');
		await expect(dlDialog.locator('.dl-input-error').first()).toBeVisible();
		await page.keyboard.press('Tab');
		await page.keyboard.press('Shift+Tab');
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `the download dialog, a field marked wrong${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, { selectors: ['.dl-input-error'], fresh: false });
				if (forced) assertForced(stops, at, [], ['.dl-input-error'], 2);
				else assertStops(stops, at, [], ['.dl-input-error'], 2);
			}
		}
		await forcedColours(page, false);
		await modes.first().click();
		await dlDialog.getByRole('button', { name: message('download', 'button_confirm') }).click();
		await expect(page.locator('.dl-bar-cancel')).toBeVisible({
			timeout: 15_000
		});
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `a show's page with a download${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, { selectors: ['.dl-bar-cancel'] });
				if (forced) assertForced(stops, at, [], ['.dl-bar-cancel']);
				else assertStops(stops, at, [], ['.dl-bar-cancel']);
			}
		}
		await forcedColours(page, false);

		// The download list, opened from the topbar: its rows clip what
		// overflows them. It is a menu: the arrow keys move through its
		// actions and wrap, and Tab leaves it (and closes it), so each
		// walk opens it again.
		const openList = async () => {
			await page.locator('.dl-dock-trigger').focus();
			if (!(await page.locator('.dl-dock-pop').isVisible())) await page.keyboard.press('Enter');
			await expect(page.locator('.dl-dock-pop')).toBeVisible();
			await page.locator('.dl-row-act').first().focus();
		};
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['ArrowDown', 'ArrowUp'] as const) {
				await openList();
				const at = `the download list${forced ? ', forced colours' : ''}, ${key}`;
				const stops = await walk(page, key, {
					selectors: ['.dl-row-act'],
					fresh: false
				});
				// One download in flight: its one action is the whole list.
				if (forced) assertForced(stops, at, [], ['.dl-row-act'], 1);
				else assertStops(stops, at, [], ['.dl-row-act'], 1);
			}
		}
	} finally {
		await stopApp(app);
	}
});

test("the rings on Continue Watching's hand-off card are drawn once and whole", async () => {
	test.setTimeout(240_000);
	const { app, page } = await launch();
	try {
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await sizeViewport(page, 1440, 900);
		// One row, played through the finale of a show a second season
		// follows, which no row resumes: its card moves on to the season.
		const row = { ...guessedHistory[0], ep_no: '6' };
		const entry = (id: string, title: string, start: string, episodes: number) => ({
			id,
			title,
			subtype: 'TV',
			start,
			episodes,
			status: 'finished',
			poster: null,
			cover: null
		});
		const handoff = {
			finished: entry(finaleShow.id, finaleShow.canonical_title, finaleShow.start_date, 6),
			next: entry(`${finaleShow.id}-2`, `${finaleShow.canonical_title} Season 2`, '2025-01-10', 12)
		};
		await page.route('**/api/**', async (r) => {
			const p = new URL(r.request().url()).pathname;
			const j = (body: unknown) =>
				answer(r, {
					status: 200,
					contentType: 'application/json',
					body: JSON.stringify(body)
				});
			if (p === '/api/history') return j([row]);
			if (p === '/api/history/card-lines') {
				return j(cardLinesAnswer(r.request().postDataJSON()));
			}
			if (p === '/api/watched-at') return j({ [row.id]: 1_700_000_000 });
			if (p.endsWith('/played')) return j(null);
			if (p.startsWith('/api/allmanga-kitsu-map/')) return j(finaleShow.id);
			if (p === `/api/kitsu/anime/${finaleShow.id}`) return j(finaleShow);
			if (p === `/api/kitsu/episodes/${finaleShow.id}`) return j(continueEpisodes.slice(0, 6));
			// The backend's hand-off from the show: on to its second season.
			if (p === `/api/watch-order/${finaleShow.id}/handoff`) return j({ handoff });
			// Which rows ask and which show a hand-off: the backend's own
			// decision, over what Home has read.
			if (p === '/api/watch-order/rail') return r.continue();
			if (p.startsWith('/api/title-match')) return j(null);
			// The source lists no episode past the sixth: the finale stands.
			if (p === '/api/availability') {
				return j({ available: true, episode_count: 6, extra_episodes: [] });
			}
			return r.fallback();
		});
		await remount(page);
		await expect(page.locator('.handoff-card').first()).toBeVisible({
			timeout: 15_000
		});
		const needs = ['.handoff-card'];
		for (const forced of [false, true]) {
			await forcedColours(page, forced);
			for (const key of ['Tab', 'Shift+Tab'] as const) {
				const at = `home with a hand-off card${forced ? ', forced colours' : ''}, ${key}`;
				const hovered: Stop[] = [];
				const covered: string[] = [];
				const underMouse = !forced && key === 'Tab';
				const stops = await walk(page, key, {
					selectors: needs,
					hovered: underMouse ? hovered : undefined,
					covered: forced ? undefined : covered
				});
				if (forced) assertForced(stops, at, ['brand'], needs);
				else assertStops(stops, at, ['brand'], needs);
				if (underMouse) assertHovered(hovered, `${at}, under the mouse`);
				expect.soft(covered, `${at}: nothing covers a ring`).toEqual([]);
			}
		}
	} finally {
		await stopApp(app);
	}
});

test("the hero's empty and failed states ring their button, under the mouse too", async () => {
	test.setTimeout(180_000);
	const { page, app } = await launch();
	try {
		await sizeViewport(page, 1440, 900);
		type Route = Parameters<Parameters<Page['route']>[1]>[0];
		const states = [
			// Trending answered with no show to feature.
			{
				label: 'empty',
				answer: (r: Route) =>
					answer(r, {
						status: 200,
						contentType: 'application/json',
						body: '[]'
					})
			},
			// Trending did not answer.
			{ label: 'failed', answer: (r: Route) => answer(r, { status: 503 }) }
		];
		for (const state of states) {
			// The latest route answers first; every other request falls
			// back to the launch's stubs.
			await page.route('**/api/**', async (r) => {
				const p = new URL(r.request().url()).pathname;
				if (p === '/api/kitsu/trending-anilist') return state.answer(r);
				return r.fallback();
			});
			await remount(page);
			const cta = page.locator('.hero-empty .btn-primary');
			await expect(cta).toBeVisible({ timeout: 15_000 });
			for (const forced of [false, true]) {
				await forcedColours(page, forced);
				const at = `the hero, ${state.label}${forced ? ', forced colours' : ''}`;
				const hovered: Stop[] = [];
				const stops = await walk(page, 'Tab', {
					selectors: ['.btn-primary'],
					hovered: forced ? undefined : hovered
				});
				if (forced) assertForced(stops, at, ['brand'], ['.btn-primary']);
				else {
					assertStops(stops, at, ['brand'], ['.btn-primary']);
					assertHovered(hovered, `${at}, under the mouse`);
				}
			}
			await forcedColours(page, false);
		}
	} finally {
		await stopApp(app);
	}
});
