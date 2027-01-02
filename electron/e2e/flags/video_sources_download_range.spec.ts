/**
 * A range download with the video sources switched on, on the packaged
 * app: an episode no site has is skipped, said, and the range goes on.
 *
 * megaplay carries every episode of the twelve but 5, zokoanime none,
 * and hianime is up with nothing. The show's page and its reads are
 * stubbed, as flags/video_sources_show_page_offer.spec.ts stubs them;
 * the availability check, the download's stream and the rest go to the
 * backend, which places the show from the catalogue's kept rows
 * (lib/e2e-catalogue.cjs) and asks the sites' stand-ins
 * (video-sites.ts). A download of episodes 4 to 6 fetches 4 from
 * megaplay with the bundled yt-dlp, skips 5, which megaplay has
 * nothing of and hianime has nothing of the show, and goes on to 6.
 * zokoanime is not asked for 5: while the show's page was open, before
 * the download began, it was asked for the show and answered that it
 * has nothing there. The downloads popover's row then
 * says episode 5 was skipped because it isn't available for this
 * download, and the folder holds 4 and 6.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`, and ffmpeg is on PATH, as the .deb
 * recommends it be: yt-dlp's own HLS download leaves the file's container
 * repair to ffmpeg and warns without it, which the backend reads as
 * ffmpeg missing, so the app asks for ffmpeg in place of downloading.
 */
import type { Page } from '@playwright/test';
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import path from 'node:path';
import { appInfo, continueKitsuMatch, defaultSettings } from '../fixtures/kitsu';
import { packagedBinary, remountFirstPage, stopApp } from '../launch';
import { SETTINGS, SHOW, launchOnSources } from '../sources-play';
import { answer } from '../stubs';
import { HIANIME_HAS_NOTHING, videoSites, type Listed } from '../video-sites';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
	const onPath = (process.env.PATH ?? '')
		.split(path.delimiter)
		.some((dir) => dir && existsSync(path.join(dir, 'ffmpeg')));
	if (!onPath) throw new Error('prereq missing: ffmpeg on PATH\ninstall it with the system package manager');
});

const TITLE = 'Stand-in Show';
const show = {
	...continueKitsuMatch,
	id: SHOW.kitsu,
	canonical_title: TITLE,
	english_title: TITLE,
	titles: { en: TITLE },
	poster_image: null,
	episode_count: 12,
	status: 'finished'
};
const episodes = Array.from({ length: 12 }, (_, i) => ({
	id: `ep-${i + 1}`,
	number: i + 1,
	relative_number: i + 1,
	canonical_title: `Episode ${i + 1}`,
	thumbnail: null,
	synopsis: null,
	season_number: null,
	length: 24,
	airdate: '2024-01-12'
}));

/** The show's page reads, stubbed, the download folder `folder`;
 *  availability, the download and the rest go to the backend. */
async function routePages(page: Page, folder: string) {
	let homeAsked: (() => void) | null = null;
	await page.route('**/api/**', async (r) => {
		const u = new URL(r.request().url());
		const p = u.pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === '/api/app-info') return j(appInfo);
		if (p === '/api/settings') {
			return j({ ...defaultSettings, ...SETTINGS, download_dir: folder });
		}
		if (p === '/api/download/default-dir') return j(folder);
		if (p === '/api/kitsu/trending-anilist' || p === '/api/kitsu/top-rated') {
			homeAsked?.();
			return j([]);
		}
		if (p.startsWith('/api/image')) return answer(r, { status: 503 });
		if (p === '/api/history') return j([]);
		if (p.startsWith('/api/history/by-kitsu/')) return j(null);
		if (p.startsWith('/api/kitsu/anime/')) return j(show);
		if (p.startsWith('/api/kitsu/episodes/')) {
			return j(u.searchParams.get('page') === '2' ? [] : episodes);
		}
		if (p.startsWith('/api/kitsu/airing/')) {
			return j({ aired: null, next_episode: null, next_airing_at: null, upcoming: [] });
		}
		if (p.startsWith('/api/aniskip/')) return j([]);
		return r.continue();
	});
	await remountFirstPage(page, () => new Promise<void>((resolve) => (homeAsked = resolve)));
}

/** Every file under `dir`, relative to it. */
function filesUnder(dir: string): string[] {
	if (!existsSync(dir)) return [];
	return fs
		.readdirSync(dir, { recursive: true, withFileTypes: true })
		.filter((e) => e.isFile())
		.map((e) => path.relative(dir, path.join(e.parentPath, e.name)));
}

test('a range download skips the episode no site has, says so, and fetches the rest', async () => {
	test.setTimeout(180_000);
	const listed: Listed[] = [1, 2, 3, 4, 6, 7, 8, 9, 10, 11, 12].map((episode) => ({
		mal: SHOW.mal,
		episode,
		mode: 'sub',
		stream: 'video'
	}));
	const sites = await videoSites({ megaplay: listed, hianime: HIANIME_HAS_NOTHING });
	const { app, page, profile } = await launchOnSources(sites);
	const folder = path.join(profile, 'downloads');
	try {
		await routePages(page, folder);
		await page.evaluate((h) => {
			const a = document.createElement('a');
			a.href = h;
			document.body.appendChild(a);
			a.click();
			a.remove();
		}, `/anime/${SHOW.kitsu}`);
		const download = page.getByRole('button', { name: 'Download', exact: true });
		await expect(download).toBeEnabled({ timeout: 30_000 });
		// zokoanime was asked for the show while its page was open, and
		// had nothing.
		await expect
			.poll(() => sites.askedOf('zokoanime').map((a) => a.url), { timeout: 30_000 })
			.toContain(`/stream/mal/${SHOW.mal}/1/sub`);
		const hianimeBefore = sites.askedOf('hianime').length;
		await download.click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: 'Range' }).click();
		// Range asks for the range it opens on and writes it into the
		// fields when the answer lands, its row busy until then. Waiting
		// for that first, the fill types over a settled range and the
		// case checks what it is for. A range landing between focus and
		// the first keystroke (mid-fill) is download-range-focus.spec.ts's
		// case.
		await expect(dialog.locator('.dl-row-eps:not([aria-busy])')).toBeVisible();
		await dialog.getByRole('spinbutton', { name: 'To episode' }).fill('6');
		await dialog.getByRole('spinbutton', { name: 'From episode' }).fill('4');
		await dialog.getByRole('button', { name: 'Start download' }).click();
		await expect(dialog).toHaveCount(0);
		const pop = page.locator('#dl-dock-pop');
		if ((await pop.count()) === 0) await page.locator('.dl-dock-trigger').click();
		await expect(pop).toContainText(
			"Skipped episode 5, which isn't available for this download.",
			{ timeout: 150_000 }
		);
		// The folder holds 4 and 6, whole, and nothing of 5.
		const files = filesUnder(folder).filter((f) => !path.basename(f).startsWith('.'));
		expect(files.sort()).toEqual([
			`${TITLE}/${TITLE} Episode 4.mp4`,
			`${TITLE}/${TITLE} Episode 6.mp4`
		]);
		for (const f of files) expect(fs.statSync(path.join(folder, f)).size).toBeGreaterThan(0);
		// 5 was asked of megaplay, which has nothing there, before 6 was;
		// zokoanime, which the page's check found has nothing of the
		// show, was asked for none of 4 to 6.
		const megaplay = sites.askedOf('megaplay').map((a) => a.url);
		expect(megaplay).toContain(`/stream/mal/${SHOW.mal}/5/sub`);
		expect(megaplay.indexOf(`/stream/mal/${SHOW.mal}/5/sub`)).toBeLessThan(
			megaplay.indexOf(`/stream/mal/${SHOW.mal}/6/sub`)
		);
		const inRange = new RegExp(`^/stream/mal/${SHOW.mal}/[456]/`);
		expect(sites.askedOf('zokoanime').filter((a) => inRange.test(a.url))).toEqual([]);
		expect(sites.askedOf('hianime').length).toBeGreaterThan(hianimeBefore);
	} finally {
		await stopApp(app);
		sites.close();
	}
});
