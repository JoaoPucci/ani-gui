/**
 * The video sources' rollout switch end to end, on the packaged app,
 * in each state.
 *
 * `video_sources` (backend/src/offer/mode.rs) chooses between the
 * released way of finding video and the video sources. The backend
 * reads it in one function, which hands each entry point its mode.
 *
 * Two things are asserted in each state. What the switch itself comes
 * to on a real launch, through the same `window.aniGui.flags` the
 * renderer's `flagOn` reads, with the app opening its window in both.
 * And what the entry points that branch on it answer: the check
 * (`POST /api/availability`), its batch, and the other audio
 * (`POST /api/availability/other-audio`), which reads the batch's
 * answer for the other mode. Off, the check is the released one: it
 * goes to its site for a show nothing is kept of, and a test launch
 * reaches no host beyond this machine (launch.ts), so it answers its
 * own "could not reach" error. On, it answers the sources' offer,
 * told the card's verdict: a card's check asks the sources in turn,
 * and this one names no Kitsu entry, so only the source with a list
 * of its own can be asked; a test launch reaches no host, so that
 * source is asked and cannot be reached, and the answer says nothing
 * is known because no source could be reached. Which sources a card's check asks, and in
 * what order, is held where a site can be watched, in the backend's
 * route tests (`api/availability_by_number_test.rs`): this file sees
 * the answer and not the requests behind it. The batch, and so the
 * other audio, reads what is kept in both states: on a fresh profile,
 * nothing, so nothing is known of the other audio either. Nothing
 * here reaches a real site in either.
 *
 * The plays branch too: the embedded player's play, the next episode
 * it prepares (a prefetch), a download, and the play of a guessed (≈)
 * Continue card, which names the card's history row and its guess in
 * place of a Kitsu entry. Off, each is the released
 * one: it goes to its site, is refused, and says it could not reach
 * it. On, each goes through the video sources' plan: the catalogue
 * and every source are refused alike, so nothing is served while a
 * source could not be asked, and each says the episode cannot be
 * played right now. Which sources were asked, and what is written,
 * is held in the backend's route tests (`api/play_routes_test.rs`).
 *
 * The renderer branches on it in one place: which of a show's two
 * versions a request naming none plays. Off, that is the uncensored
 * one, as released; on, it is the standard one, the copy the
 * episode's number plays. So a show's page shows that version selected
 * until another is chosen, and a choice of the other is named on the
 * play it starts. The show's page is answered by stubs here, and the
 * play goes to the backend, which answers it as above.
 *
 * An entry point that gains a branch adds its behaviour in each state
 * to this file with the change that gives it one.
 *
 * Off is the default and every unverified file's answer: no file
 * named, and a file turning it on that nobody signed. On is a file
 * signed by the test-run key, which only a test-run build trusts.
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from '../policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFlagsFile, type Signer } from '../flags-file';
import type { Page } from '@playwright/test';
import { continueKitsuMatch } from '../fixtures/kitsu';
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from '../launch';
import { answer } from '../stubs';

const FLAG = 'video_sources';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A scratch profile for one launch: its HOME and XDG directories. */
function scratchProfile(): { dir: string; env: Record<string, string> } {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-video-sources-'));
	const env: Record<string, string> = { HOME: dir };
	for (const [name, sub] of [
		['XDG_CONFIG_HOME', 'config'],
		['XDG_CACHE_HOME', 'cache'],
		['XDG_STATE_HOME', 'state'],
		['XDG_DATA_HOME', 'data']
	] as const) {
		env[name] = path.join(dir, sub);
	}
	return { dir, env };
}

/** What the check and its batch answered. */
interface Checked {
	status: number;
	answer: Record<string, unknown> | null;
	batch: unknown;
	otherAudio: unknown;
}

/** What a play, a prefetch and a download answered: the two plays'
 *  status and body, and the download's last event. */
interface Played {
	play: { status: number; answer: Record<string, unknown> | null };
	prefetch: { status: number; answer: Record<string, unknown> | null };
	guessed: { status: number; answer: Record<string, unknown> | null };
	download: { event: string | null; answer: Record<string, unknown> | null };
}

/** A show nothing is kept of, by its Kitsu entry. */
const PLAY = {
	title: 'A Show No Site Lists',
	episode: '1',
	mode: 'sub',
	kitsu_id: '1',
	episode_count: 12
};

/** A guessed Continue card's play of the same show: the card's row and
 *  its guess, and no Kitsu entry. */
const GUESSED = {
	title: PLAY.title,
	episode: PLAY.episode,
	mode: PLAY.mode,
	episode_count: PLAY.episode_count,
	guess_row: 'listing:a-show-no-site-lists-31',
	guess_id: PLAY.kitsu_id
};

/** The last event of an event stream's text, and its data. */
function lastEvent(text: string): { event: string | null; answer: Record<string, unknown> | null } {
	const blocks = text.split('\n\n').filter((block) => block.trim() !== '');
	const last = blocks.at(-1) ?? '';
	const field = (name: string) =>
		last
			.split('\n')
			.find((line) => line.startsWith(`${name}:`))
			?.slice(name.length + 1)
			.trim() ?? null;
	const data = field('data');
	return { event: field('event'), answer: data === null ? null : asObject(data) };
}

/** Launch the app with the flags file `file` returns for the profile's
 *  directory (or none), read what the window was opened with, and ask
 *  the backend the check a card makes for a show, then the batch and
 *  the other audio; then play an episode, prepare the next and
 *  download one. */
async function launchWith(
	file: (dir: string) => string | null
): Promise<{ origin: unknown; flags: unknown; checked: Checked; played: Played }> {
	const { dir, env } = scratchProfile();
	const named = file(dir);
	const app = await launchPackagedApp(
		{ ...(process.env as Record<string, string>), ...env },
		{ profile: dir, ...(named === null ? {} : { flagsFile: named }) }
	);
	try {
		const page = await appWindow(app);
		await page.waitForFunction(() => Boolean(window.aniGui?.apiBase));
		const bridge = await page.evaluate(() => ({
			origin: window.aniGui?.flagsOrigin,
			flags: window.aniGui?.flags,
			apiBase: window.aniGui?.apiBase,
			secret: window.aniGui?.internalSecret
		}));
		const post = (route: string, body: unknown) =>
			fetch(`${bridge.apiBase}${route}`, {
				method: 'POST',
				headers: {
					'x-ani-gui-internal-secret': bridge.secret ?? '',
					'content-type': 'application/json'
				},
				body: JSON.stringify(body)
			});
		// A card's check: nobody waits on it.
		const check = await post('/api/availability', {
			title: 'A Show No Site Lists',
			mode: 'sub',
			background: true
		});
		const text = await check.text();
		const batch = await post('/api/availability/batch', { kitsu_ids: ['1'], mode: 'sub' });
		const otherAudio = await post('/api/availability/other-audio', {
			kitsu_id: '1',
			mode: 'sub',
			episode: 1
		});
		const answered = async (response: Response) => ({
			status: response.status,
			answer: asObject(await response.text())
		});
		const play = await answered(await post('/api/play', PLAY));
		const prefetch = await answered(
			await post('/api/play', { ...PLAY, episode: '2', prefetch: true })
		);
		const guessed = await answered(await post('/api/play', GUESSED));
		const query = new URLSearchParams({
			...Object.fromEntries(Object.entries(PLAY).map(([k, v]) => [k, String(v)])),
			download_dir: path.join(dir, 'downloads')
		});
		const download = await fetch(`${bridge.apiBase}/api/download/stream?${query}`, {
			headers: { 'x-ani-gui-internal-secret': bridge.secret ?? '' }
		});
		return {
			origin: bridge.origin,
			flags: bridge.flags,
			checked: {
				status: check.status,
				answer: asObject(text),
				batch: await batch.json(),
				otherAudio: await otherAudio.json()
			},
			played: { play, prefetch, guessed, download: lastEvent(await download.text()) }
		};
	} finally {
		await stopApp(app);
	}
}

/** `text` as a JSON object, or null when it is not one. */
function asObject(text: string): Record<string, unknown> | null {
	try {
		const read: unknown = JSON.parse(text);
		return typeof read === 'object' && read !== null ? (read as Record<string, unknown>) : null;
	} catch {
		return null;
	}
}

/** Nothing is kept on a fresh profile: the batch lists no show. */
const NOTHING_KEPT = { cached: {}, playable_episode_counts: {} };

/** With nothing kept, nothing is known of the other audio. */
const NOTHING_KNOWN = { show: null, episode: null };

/** The released check answered. It asks its site for a show nothing
 *  is kept of, a test launch reaches no host beyond this machine, and
 *  the released check says so with its own error: no offer, and not
 *  some other route's failure either. */
function expectReleased(checked: Checked) {
	expect(checked.status).toBe(503);
	expect(checked.answer).toEqual({ key: 'error.network.unreachable', kind: 'network' });
	expect(checked.batch).toEqual(NOTHING_KEPT);
	expect(checked.otherAudio).toEqual(NOTHING_KNOWN);
}

/** The sources' offer answered: the source asked could not be
 *  reached, which is no verdict, said as out of reach. It names no
 *  source. */
function expectOffer(checked: Checked) {
	expect(checked.status).toBe(200);
	expect(checked.answer).toMatchObject({
		available: false,
		episode_count: null,
		unsettled: 'unreachable',
		known_upto: null,
		withheld: [],
		pending: false
	});
	expect(typeof checked.answer?.revision).toBe('string');
	expect(checked.answer).not.toHaveProperty('provider');
	expect(checked.batch).toEqual(NOTHING_KEPT);
	expect(checked.otherAudio).toEqual(NOTHING_KNOWN);
}

/** The released plays answered: each went to its site, was refused,
 *  and says it could not reach it. */
function expectReleasedPlays(played: Played) {
	const unreachable = { key: 'error.network.unreachable', kind: 'network' };
	expect(played.play).toEqual({ status: 503, answer: unreachable });
	expect(played.prefetch).toEqual({ status: 503, answer: unreachable });
	expect(played.guessed).toEqual({ status: 503, answer: unreachable });
	expect(played.download).toEqual({ event: 'error', answer: unreachable });
}

/** The video sources' plays answered: nothing served while a source
 *  could not be asked, so the episode cannot be played right now. */
function expectSourcesPlays(played: Played) {
	const notNow = { key: 'error.play.not_playable_now', kind: 'not_playable_now' };
	expect(played.play).toEqual({ status: 503, answer: notNow });
	expect(played.prefetch).toEqual({ status: 503, answer: notNow });
	expect(played.guessed).toEqual({ status: 503, answer: notNow });
	expect(played.download).toEqual({ event: 'error', answer: notNow });
}

const turnOn = (signer: Signer) => (dir: string) => writeFlagsFile(dir, { [FLAG]: true }, signer);

test('video_sources off: no flags file named, the default', async () => {
	const launch = await launchWith(() => null);
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
	expectReleased(launch.checked);
	expectReleasedPlays(launch.played);
});

test('video_sources off: a file turns it on, but nobody signed it', async () => {
	const launch = await launchWith(turnOn('unsigned'));
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
	expectReleased(launch.checked);
	expectReleasedPlays(launch.played);
});

test('video_sources on: a file turns it on, signed by the test-run key', async () => {
	const launch = await launchWith(turnOn('test-run key'));
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: true } });
	expectOffer(launch.checked);
	expectSourcesPlays(launch.played);
});

/** A show of twelve aired episodes that the streaming site lists twice. */
const SHOW = { ...continueKitsuMatch, id: '1' };
const TWO_VERSIONS = [
	{ kind: 'uncensored', show_key: 'site:show-1-uncensored' },
	{ kind: 'standard', show_key: 'site:show-1' }
];

/** Answers the show's page: the show, its episodes and schedule, its
 *  history, and a check naming its two versions. Every other request
 *  goes to the backend. */
async function routeShowListedTwice(page: Page) {
	await page.route('**/api/**', async (r) => {
		const p = new URL(r.request().url()).pathname;
		const j = (body: unknown) =>
			answer(r, { status: 200, contentType: 'application/json', body: JSON.stringify(body) });
		if (p === `/api/kitsu/anime/${SHOW.id}`) return j(SHOW);
		if (p.startsWith('/api/kitsu/episodes/')) return j([]);
		if (p.startsWith('/api/kitsu/airing/')) {
			return j({ aired: 12, next_episode: null, next_airing_at: null, upcoming: [] });
		}
		if (p === '/api/kitsu/search') return j([]);
		if (p.startsWith('/api/history/by-kitsu/')) return j(null);
		if (p === '/api/availability') {
			return j({
				available: true,
				episode_count: 12,
				extra_episodes: [],
				versions: TWO_VERSIONS
			});
		}
		return r.fallback();
	});
}

/** The version the show's page showed selected, and the version the
 *  play a click started named after the other was chosen. */
interface Picked {
	shown: string | null;
	other: string;
	named: string | null;
}

/** Launch with the flags file `file` gives, open the show's page,
 *  read the version shown selected, choose the other, and play. */
async function pickWith(file: (dir: string) => string | null): Promise<Picked> {
	const { dir, env } = scratchProfile();
	const named = file(dir);
	const app = await launchPackagedApp(
		{ ...(process.env as Record<string, string>), ...env },
		{ profile: dir, ...(named === null ? {} : { flagsFile: named }) }
	);
	try {
		const page = await appWindow(app);
		await routeShowListedTwice(page);
		const plays: string[] = [];
		page.on('request', (request) => {
			const url = new URL(request.url());
			if (url.pathname === '/api/play/stream' && !url.searchParams.has('prefetch')) {
				plays.push(request.url());
			}
		});
		await page.evaluate((href) => {
			const a = document.createElement('a');
			a.href = href;
			document.body.appendChild(a);
			a.click();
			a.remove();
		}, `/anime/${SHOW.id}`);
		const group = page.getByRole('radiogroup', { name: 'Which version to play' });
		await expect(group).toBeVisible({ timeout: 15_000 });
		const shown = await group.getByRole('radio', { checked: true }).textContent();
		const other = (await group.getByRole('radio', { checked: false }).textContent())?.trim() ?? '';
		await group.getByRole('radio', { name: other, exact: true }).click();
		await expect(group.getByRole('radio', { name: other, exact: true })).toHaveAttribute(
			'aria-checked',
			'true'
		);
		const play = page.locator('.actions button.btn-glass');
		await expect(play).toBeEnabled({ timeout: 15_000 });
		await play.click();
		await expect.poll(() => plays.length, { timeout: 15_000 }).toBeGreaterThan(0);
		return {
			shown: shown?.trim() ?? null,
			other,
			named: new URL(plays[0]).searchParams.get('version')
		};
	} finally {
		await stopApp(app);
	}
}

test('video_sources off: a show listed twice plays the uncensored version unless another is chosen', async () => {
	const picked = await pickWith(() => null);
	expect(picked).toEqual({ shown: 'Uncensored', other: 'Standard', named: 'standard' });
});

test('video_sources on: a show listed twice plays the standard version unless another is chosen', async () => {
	const picked = await pickWith(turnOn('test-run key'));
	expect(picked).toEqual({ shown: 'Standard', other: 'Uncensored', named: 'uncensored' });
});
