/**
 * Chromium's own requests meet the launch's refusing proxy, as the
 * backend's do.
 *
 * Every test launch hands the app a proxy that refuses every
 * connection beyond this machine and records it (launch.ts,
 * `outboundAttempts`). The backend reads it from the environment. So
 * does Chromium, unless it runs on a desktop whose own proxy settings
 * it reads instead: GNOME, KDE and the desktops built on them. There a
 * request the app's Chromium made went around the proxy, unrecorded.
 * That is how a dictionary download from Electron's spellchecker went
 * unseen on a developer's GNOME machine and was seen on CI's runner,
 * whose Xvfb session names no desktop.
 *
 * So the launch here names one, whatever desktop the run is on: KDE,
 * with a proxy setting of its own in the launch's scratch profile that
 * says to use no proxy. Chromium reads KDE's setting from KDEHOME
 * alone when that is set, so nothing of the machine's own setup is
 * read, and obeys it over the environment: only the launch's
 * command-line proxy can bring the request to the refusing proxy, on
 * CI and on a developer's machine alike. (Chromium falls back to the
 * environment if it cannot watch that setting for changes, when the
 * machine has run out of inotify instances; the spec then passes
 * without the switch.)
 *
 * The main process's session asks for a host under `.example`, which
 * does not resolve: an attempt made directly fails at the name, and
 * nothing answers it. Through the proxy, it is refused and recorded.
 * The request has to be in the record.
 *
 * What this does not cover: spawnPackagedApp, the launch for a spec
 * that owns the app's output, passes the same switch, and nothing
 * checks that it keeps doing so (tests/arch/e2e_launch.sh says the
 * same of its other switches).
 *
 * Pre-condition: `pnpm run package:e2e` has produced
 * `dist-e2e/linux-unpacked/`.
 */
import { expect, test } from './policy-guard';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appWindow, launchPackagedApp, outboundAttempts, packagedBinary, stopApp } from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const HOST = 'chromium-proxy.example';

test("a request Chromium makes for the app is refused and recorded by the launch's proxy", async () => {
	test.setTimeout(120_000);
	const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'ani-gui-e2e-chromium-proxy-'));
	// KDE's proxy setting, which Chromium reads from
	// $KDEHOME/share/config when KDEHOME is set: no proxy.
	const kdeHome = path.join(profile, 'kde');
	fs.mkdirSync(path.join(kdeHome, 'share', 'config'), { recursive: true });
	fs.writeFileSync(
		path.join(kdeHome, 'share', 'config', 'kioslaverc'),
		'[Proxy Settings]\nProxyType=0\n'
	);
	const app = await launchPackagedApp(
		{
			...(process.env as Record<string, string>),
			XDG_CURRENT_DESKTOP: 'KDE',
			KDEHOME: kdeHome,
			XDG_STATE_HOME: path.join(profile, 'state'),
			XDG_CONFIG_HOME: path.join(profile, 'config'),
			XDG_CACHE_HOME: path.join(profile, 'cache'),
			XDG_DATA_HOME: path.join(profile, 'data'),
			ANI_GUI_UNATTENDED: '1'
		},
		{ profile }
	);
	try {
		await appWindow(app);
		const outcome = await app.evaluate(async ({ session }, url) => {
			try {
				const res = await session.defaultSession.fetch(url);
				return `answered ${res.status}`;
			} catch (err) {
				return `failed: ${(err as Error).message}`;
			}
		}, `https://${HOST}/`);
		expect(outcome, 'nothing answers the request').toMatch(/^failed/);
		expect(outboundAttempts(app), 'the proxy saw the request').toContain(`CONNECT ${HOST}:443`);
	} finally {
		await stopApp(app);
	}
});
