/**
 * A play with the video sources switched on, served, on the packaged
 * app: the first site in the sources' order that has the episode plays
 * it, and a test build's player names that site.
 *
 * The sites are video-sites.ts's stand-ins, and the play is the home
 * page's Continue card, through the backend's plan (sources-play.ts).
 * megaplay is asked first and zokoanime after it; hianime's stand-in is
 * down throughout, and neither play waits on it. The label beside the
 * time is the backend's account of the session (`/api/play/source`),
 * which a release has no route for (flag-overrides-release.spec.ts);
 * with the switch on it names the source and the audio, and no site is
 * named anywhere else on the page.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import { existsSync } from 'node:fs';
import { packagedBinary, stopApp } from '../launch';
import {
	SHOW,
	episodePagesAsked,
	launchOnSources,
	pictureUp,
	playFromContinueOnSources,
	routeSourcesPlay
} from '../sources-play';
import { videoSites, type Listed } from '../video-sites';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const episode6 = (site: 'megaplay' | 'zokoanime'): Record<string, Listed[]> => ({
	[site]: [{ mal: SHOW.mal, episode: 6, mode: 'sub', stream: 'video' }]
});

/** The page's text with the source label taken out. */
async function textBesideTheLabel(page: Page): Promise<string> {
	return page.evaluate(() => {
		const body = document.body.cloneNode(true) as HTMLElement;
		body.querySelectorAll('[data-testid="player-source"]').forEach((el) => el.remove());
		return body.innerText;
	});
}

for (const site of ['megaplay', 'zokoanime'] as const) {
	test(`the episode plays from ${site}, the first site that has it, and the label names it`, async () => {
		test.setTimeout(120_000);
		const sites = await videoSites(episode6(site));
		const { app, page, profile } = await launchOnSources(sites);
		try {
			const play = await routeSourcesPlay(page, profile);
			await playFromContinueOnSources(page, play);
			await pictureUp(page);
			await page.locator('section.player-frame').hover();
			await expect(page.getByTestId('player-source')).toHaveText(`source: ${site} · sub`, {
				timeout: 30_000
			});
			// megaplay is asked first. It served the episode, or said it
			// has nothing there, before zokoanime was asked for it.
			const asked = `${SHOW.mal}/6/sub`;
			expect(episodePagesAsked(sites, 'megaplay')[0]).toBe(asked);
			if (site === 'zokoanime') {
				const at = (host: 'megaplay' | 'zokoanime') =>
					sites.askedOf(host).find((a) => a.url === `/stream/mal/${asked}`)?.at ?? Infinity;
				expect(at('megaplay')).toBeLessThan(at('zokoanime'));
			}
			expect(await textBesideTheLabel(page)).not.toMatch(/megaplay|zokoanime|hianime/i);
		} finally {
			await stopApp(app);
			sites.close();
		}
	});
}
