/**
 * What a viewer types into the download dialog's fields is what they
 * typed, even when what the dialog writes there lands first.
 *
 * The dialog writes into two kinds of field after it opened. Pressing
 * Range asks the backend for the range to open on, and writes it into
 * From and To when the answer lands. A page reads the default folder
 * once, and hands it to a dialog already open when it lands late. Either
 * is written unless the viewer typed first, into a field that is empty
 * until then and can be typed in. A viewer who had clicked into it, and
 * not typed yet, had what they typed next go after what was written:
 * "4" after a From of 1 read 14. The field they are in now has what was
 * written selected, so the next keystroke replaces it.
 *
 * Typing is the subject, so this runs in the packaged app's Chromium:
 * where a keystroke goes is the browser's, and the renderer's tests
 * cannot see it. What is written is held until the viewer is in the
 * field, then let through: the opening range to the backend, which works
 * it out, and the default folder to the stub.
 */
import { type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { withColdLaunchRetry } from '../lib/cold-launch.cjs';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appInfo, defaultSettings, topRated, trending } from './fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp, stopDeadApp } from './launch';
import { answer } from './stubs';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const COUNT = 12;
const DEFAULT_DIR = '/tmp/ani-gui-e2e-downloads';
const SHOW = { ...topRated[0], episode_count: COUNT, cover_image: null };

/** A message from the shipped English catalogue. */
function message(file: string, key: string): string {
	const p = path.resolve(__dirname, '../../frontend/messages/en', `${file}.json`);
	return JSON.parse(fs.readFileSync(p, 'utf8'))[key] as string;
}

async function launchOnce(onLaunch: (app: ElectronApplication) => void) {
	const tmp = path.join(os.tmpdir(), `ani-gui-dl-range-focus-${process.pid}-${Date.now()}`);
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
		{ profile: tmp }
	);
	onLaunch(app);
	const page = await appWindow(app);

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
		if (p === '/api/kitsu/top-rated') return j([SHOW]);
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
		if (p.startsWith('/api/kitsu/anime/')) return j(SHOW);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p === '/api/download/default-dir') return j(DEFAULT_DIR);
		if (p === '/api/availability') {
			return j({ available: true, episode_count: COUNT, extra_episodes: [] });
		}
		if (p === '/api/kitsu/search') return j([]);
		return j(null);
	});

	const homeUrl = page.url();
	await page.waitForLoadState('networkidle', { timeout: 5_000 }).catch(() => {});
	await page.goto('about:blank');
	await page.goto(homeUrl, { waitUntil: 'domcontentloaded' });
	return { app, page };
}

async function launch() {
	let pending: ElectronApplication | null = null;
	return withColdLaunchRetry(
		async () => {
			const launched = await launchOnce((app) => {
				pending = app;
			});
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

/** Opens the show's page from Home, and gives its Download button once
 *  it can be pressed. */
async function openShow(page: Page): Promise<Locator> {
	const card = page.locator(`a[href$="/anime/${SHOW.id}"]`).first();
	await expect(card).toBeVisible({ timeout: 15_000 });
	await card.click();
	await expect.poll(() => page.url(), { timeout: 10_000 }).toContain(`/anime/${SHOW.id}`);
	const download = page.getByRole('button', {
		name: message('detail', 'download_button'),
		exact: true
	});
	await expect(download).toBeEnabled({ timeout: 15_000 });
	return download;
}

test('a range typed into the field the viewer is in replaces the one that landed there', async () => {
	test.setTimeout(120_000);
	const { app, page } = await launch();
	// Lets the held opening range through; set once it is held.
	let letThrough: () => void = () => {};
	try {
		const download = await openShow(page);

		// From here on, the opening range waits until the viewer is in From.
		const held = new Promise<void>((r) => (letThrough = r));
		await page.route('**/api/availability/steps', async (r) => {
			await held;
			return r.fallback();
		});

		await download.click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		await dialog.getByRole('button', { name: message('download', 'mode_range') }).click();
		const row = dialog.locator('.dl-row-eps');
		await expect(row).toHaveAttribute('aria-busy', 'true');
		const from = dialog.getByRole('spinbutton', {
			name: message('download', 'range_from_aria_label')
		});
		const to = dialog.getByRole('spinbutton', {
			name: message('download', 'range_to_aria_label')
		});
		await from.click();
		await expect(from).toBeFocused();
		await expect(from).toHaveValue('');

		letThrough();
		await expect(row).not.toHaveAttribute('aria-busy', 'true');
		await expect(to).not.toHaveValue('');
		const written = await from.inputValue();
		expect(written, 'the opening range is written into From').not.toBe('');

		await page.keyboard.type('4');
		await expect(from).toHaveValue('4');
		// To, which the viewer is not in, keeps what was written.
		await expect(to).not.toHaveValue('');
	} finally {
		// A failure while it is held leaves nothing waiting on it.
		letThrough();
		await stopApp(app);
	}
});

test('a folder typed into the field the viewer is in replaces the default that landed there', async () => {
	test.setTimeout(120_000);
	const { app, page } = await launch();
	// Lets the held default folder through; set once it is held.
	let letThrough: () => void = () => {};
	try {
		// The show's page reads the default folder as it opens: held until
		// the viewer is in the folder field.
		const held = new Promise<void>((r) => (letThrough = r));
		await page.route('**/api/download/default-dir', async (r) => {
			await held;
			return r.fallback();
		});
		const download = await openShow(page);

		await download.click();
		const dialog = page.getByRole('dialog');
		await expect(dialog).toBeVisible();
		const folder = dialog.getByLabel(message('download', 'label_directory'));
		await expect(folder).toHaveValue('');
		await folder.click();
		await expect(folder).toBeFocused();

		letThrough();
		await expect(folder).toHaveValue(DEFAULT_DIR);

		await page.keyboard.type('x');
		await expect(folder).toHaveValue('x');
	} finally {
		// A failure while it is held leaves nothing waiting on it.
		letThrough();
		await stopApp(app);
	}
});
