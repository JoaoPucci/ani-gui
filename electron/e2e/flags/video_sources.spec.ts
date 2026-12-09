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
 * own "could not reach" error. On, it answers the
 * sources' offer, and a check nobody waits on is answered from what
 * is kept: on a fresh profile that is nothing, said as such. That it
 * asks no site is held where a site can be watched, in the backend's
 * route tests (`api/availability_test.rs`): this file sees the answer
 * and not the requests behind it. The batch, and so the other audio,
 * reads what is kept in both states: on a fresh profile, nothing, so
 * nothing is known of the other audio either. Nothing here reaches a
 * real site in either.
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
import { appWindow, launchPackagedApp, packagedBinary, stopApp } from '../launch';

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

/** Launch the app with the flags file `file` returns for the profile's
 *  directory (or none), read what the window was opened with, and ask
 *  the backend the check a card makes for a show, then the batch. */
async function launchWith(
	file: (dir: string) => string | null
): Promise<{ origin: unknown; flags: unknown; checked: Checked }> {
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
		return {
			origin: bridge.origin,
			flags: bridge.flags,
			checked: {
				status: check.status,
				answer: asObject(text),
				batch: await batch.json(),
				otherAudio: await otherAudio.json()
			}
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

/** The sources' offer answered, from what is kept: nothing, which is
 *  no verdict. It names no source. */
function expectOffer(checked: Checked) {
	expect(checked.status).toBe(200);
	expect(checked.answer).toMatchObject({
		available: false,
		episode_count: null,
		unsettled: 'unanswered',
		known_upto: null,
		withheld: [],
		pending: false
	});
	expect(typeof checked.answer?.revision).toBe('string');
	expect(checked.answer).not.toHaveProperty('provider');
	expect(checked.batch).toEqual(NOTHING_KEPT);
	expect(checked.otherAudio).toEqual(NOTHING_KNOWN);
}

const turnOn = (signer: Signer) => (dir: string) => writeFlagsFile(dir, { [FLAG]: true }, signer);

test('video_sources off: no flags file named, the default', async () => {
	const launch = await launchWith(() => null);
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
	expectReleased(launch.checked);
});

test('video_sources off: a file turns it on, but nobody signed it', async () => {
	const launch = await launchWith(turnOn('unsigned'));
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: false } });
	expectReleased(launch.checked);
});

test('video_sources on: a file turns it on, signed by the test-run key', async () => {
	const launch = await launchWith(turnOn('test-run key'));
	expect(launch).toMatchObject({ origin: 'test', flags: { [FLAG]: true } });
	expectOffer(launch.checked);
});
