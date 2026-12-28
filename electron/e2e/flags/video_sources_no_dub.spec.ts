/**
 * An episode no site has a real dub of, met in the player with the
 * video sources switched on and the show on Dub, on the packaged app.
 *
 * The Continue card plays episode 6 in dub, from megaplay's stand-in.
 * Episode 7 has no real dub anywhere: megaplay has its sub alone and
 * answers its card for the dub; zokoanime serves the same file under
 * the episode's sub and dub pages, which the backend's check of a dub
 * zokoanime serves finds to be the sub's audio (backend/src/sources/
 * dub.rs); hianime carries nothing. So the backend answers that the
 * episode has no dub, and the player offers it with subtitles:
 *
 * - stepped onto with Next, it says so, keeps the dub for later
 *   episodes, and plays the subtitled episode in one click;
 * - reached by auto-play, it plays subtitled at once, with the slip
 *   under the player saying why.
 *
 * Either way the episode after it is asked for in dub again.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import { packagedBinary, stopApp } from '../launch';
import { playToEnd } from '../player-end';
import {
	SHOW,
	episodePagesAsked,
	launchOnSources,
	pictureUp,
	playFromContinueOnSources,
	routeSourcesPlay
} from '../sources-play';
import { HIANIME_HAS_NOTHING, videoSites, type Listed } from '../video-sites';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const at = (episode: number, mode: 'sub' | 'dub', stream: Listed['stream'] = 'video'): Listed => ({
	mal: SHOW.mal,
	episode,
	mode,
	stream
});

/** The sites: 6 dubbed on megaplay; 7 subbed on megaplay, and on
 *  zokoanime one file under both its pages; hianime carrying nothing. */
async function sitesWithNoDubOf7() {
	return videoSites({
		megaplay: [at(6, 'dub', 'dual-audio'), at(7, 'sub')],
		zokoanime: [at(7, 'sub'), at(7, 'dub')],
		hianime: HIANIME_HAS_NOTHING
	});
}

/** Every play the page asks the backend for: its episode, its audio
 *  and whether it is a warm of an episode ahead. */
function playsAsked(page: Page): { episode: string; mode: string; prefetch: boolean }[] {
	const asked: { episode: string; mode: string; prefetch: boolean }[] = [];
	page.on('request', (r) => {
		const u = new URL(r.url());
		if (u.pathname !== '/api/play/stream') return;
		asked.push({
			episode: u.searchParams.get('episode') ?? '',
			mode: u.searchParams.get('mode') ?? '',
			prefetch: u.searchParams.get('prefetch') === '1'
		});
	});
	return asked;
}

/** The player's Next, once it is drawn open: the steps and the
 *  settings are in, so the end of the episode is decided on them. */
async function nextOpen(page: Page) {
	const next = page
		.getByRole('group', { name: 'Episode navigation' })
		.getByRole('button', { name: 'Next episode' });
	await expect(next).toBeEnabled({ timeout: 30_000 });
	return next;
}

/** The player's account of the session beside the time. */
async function sourceLabel(page: Page) {
	await page.locator('section.player-frame').hover();
	return page.getByTestId('player-source');
}

test('stepped onto with Next, an episode with no dub says so and plays with subtitles in one click', async () => {
	test.setTimeout(120_000);
	const sites = await sitesWithNoDubOf7();
	const { app, page, profile } = await launchOnSources(sites);
	try {
		const asked = playsAsked(page);
		const play = await routeSourcesPlay(page, profile, { settings: { mode: 'dub' } });
		await playFromContinueOnSources(page, play);
		await pictureUp(page);
		await (await nextOpen(page)).click();
		await expect(page.getByText('No dub for this episode', { exact: true })).toBeVisible({
			timeout: 30_000
		});
		await expect(page.getByText('The dub stays on for later episodes.')).toBeVisible();
		// Every site was asked for the dub, zokoanime's twice over: its
		// dub, and its sub to compare it with.
		expect(episodePagesAsked(sites, 'megaplay')).toContain(`${SHOW.mal}/7/dub`);
		expect(episodePagesAsked(sites, 'zokoanime')).toEqual(
			expect.arrayContaining([`${SHOW.mal}/7/dub`, `${SHOW.mal}/7/sub`])
		);
		await page.getByRole('button', { name: 'Watch with subtitles' }).click();
		await expect
			.poll(() => new URL(page.url()).searchParams.get('episode'), { timeout: 30_000 })
			.toBe('7');
		await pictureUp(page);
		await expect(await sourceLabel(page)).toHaveText('source: megaplay · sub (no dub)', {
			timeout: 30_000
		});
		expect(asked).toContainEqual({ episode: '7', mode: 'sub', prefetch: false });
		// The show is still on Dub: the episode after it is asked in dub.
		await expect
			.poll(() => asked.filter((a) => a.episode === '8').map((a) => a.mode), { timeout: 30_000 })
			.toContain('dub');
		expect(asked.filter((a) => a.episode === '8').map((a) => a.mode)).not.toContain('sub');
	} finally {
		await stopApp(app);
		sites.close();
	}
});

test('reached by auto-play, an episode with no dub plays with subtitles at once, and the slip says why', async () => {
	test.setTimeout(120_000);
	const sites = await sitesWithNoDubOf7();
	const { app, page, profile } = await launchOnSources(sites);
	try {
		const asked = playsAsked(page);
		const play = await routeSourcesPlay(page, profile, {
			settings: { mode: 'dub', auto_play_next: true }
		});
		await playFromContinueOnSources(page, play);
		await pictureUp(page);
		await expect(
			page.getByRole('button', { name: 'Auto-play next episode', exact: true })
		).toHaveAttribute('aria-pressed', 'true');
		await nextOpen(page);
		expect(await playToEnd(page)).toBe(true);
		await expect
			.poll(() => new URL(page.url()).searchParams.get('episode'), { timeout: 30_000 })
			.toBe('7');
		await pictureUp(page);
		await expect(page.getByTestId('dub-slip')).toContainText(
			'No dub for this episode. Playing with subtitles.',
			{ timeout: 30_000 }
		);
		await expect(page.getByText('No dub for this episode', { exact: true })).toHaveCount(0);
		expect(asked).toContainEqual({ episode: '7', mode: 'sub', prefetch: false });
		await expect
			.poll(() => asked.filter((a) => a.episode === '8').map((a) => a.mode), { timeout: 30_000 })
			.toContain('dub');
		expect(asked.filter((a) => a.episode === '8').map((a) => a.mode)).not.toContain('sub');
	} finally {
		await stopApp(app);
		sites.close();
	}
});
