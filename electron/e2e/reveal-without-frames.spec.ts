/**
 * The app's window opens where it gets no frames while hidden.
 *
 * The window is made hidden and revealed once its page says it has
 * rendered, which takes two animation frames (lib/app-window.cjs). Under
 * native Wayland with software compositing — a virtual machine, a GPU
 * that failed or is blocklisted, `--disable-gpu` — a window that is not
 * on screen gets no frames after its first, so that word never came,
 * the splash went stuck at 15 s and the boot failed at the first-show
 * deadline. The page now says it has mounted first, which needs no
 * frame, and a window whose rendered word does not follow is mapped
 * behind the splash so its frames resume (frameWake, wakeHidden).
 *
 * What each run proves: locally the suite runs on Wayland, in
 * tools/headless-wayland.sh's GNOME Shell session, where a hidden window
 * under `--disable-gpu` really gets no frames: there the first test
 * fails without the wake, and asserts that the wake is what opened the
 * window. Not every launch there needs it: in some, the page's rendered
 * word arrives before the wake is due, and nothing is woken. The test
 * then launches again, WAKE_ATTEMPTS launches in all at most. CI runs
 * on Xvfb, where X11 keeps hidden windows ticking with or without a
 * GPU: there it checks only that a launch without GPU acceleration
 * opens, and cannot see the Wayland defect.
 *
 * Maximized, too, is checked differently on each (openedMaximized): the
 * compositor grants the reveal's maximize on Wayland; Xvfb has no window
 * manager to grant one, so there the window is checked to have opened at
 * the work area's size, the maximized size a fresh profile opens it at.
 * That the reveal and the wake ask for the maximize is unit-tested
 * (lib/splash.test.cjs, lib/app-window.test.cjs).
 */
import { type ElectronApplication } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expectedPlatform } from '../lib/e2e-display.cjs';
import { launchPackagedApp, packagedBinary, splashState, stopApp } from './launch';
import { expect, test } from './policy-guard';

test.beforeAll(() => {
	if (!fs.existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

/** A fresh profile: HOME and the XDG directories under one scratch dir. */
function profileEnv() {
	const tmp = path.join(os.tmpdir(), `ani-gui-reveal-${process.pid}-${Date.now()}`);
	fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });
	return {
		tmp,
		env: {
			...process.env,
			HOME: path.join(tmp, 'home'),
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: path.join(tmp, 'config'),
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data')
		}
	};
}

/** What the main process saw of the reveal: the renderer's words and the
 *  wake (lib/app-window.cjs), and the windows still open. */
function revealRecord(app: ElectronApplication) {
	return app.evaluate(({ BrowserWindow, screen }) => {
		const main = (process as unknown as { mainModule: NodeJS.Module }).mainModule;
		const appWindow = main.require('./lib/app-window.cjs');
		return {
			ready: appWindow.lastAppReady(),
			// Absent from a build that predates the wake.
			wake: typeof appWindow.lastWake === 'function' ? appWindow.lastWake() : null,
			windows: BrowserWindow.getAllWindows()
				.filter((w) => !w.isDestroyed())
				.map((w) => ({
					splash: (w as unknown as Record<string, unknown>).aniGuiSplash === true,
					visible: w.isVisible()
				})),
			// The one window bootDone leaves: the app's own.
			shape: BrowserWindow.getAllWindows()
				.filter((w) => !w.isDestroyed())
				.map((w) => {
					const [width, height] = w.getSize();
					return { maximized: w.isMaximized(), width, height };
				})[0],
			workArea: screen.getPrimaryDisplay().workAreaSize
		};
	});
}

/** The app's window opened maximized, as far as the display can show it.
 *  On Wayland the compositor grants the maximize the reveal asks for.
 *  Xvfb has no window manager, and nothing grants it; there the window
 *  keeps the size it was made at, which for a fresh profile is the work
 *  area (lib/window-geometry.cjs initialSize). A window made at exactly
 *  the screen's size, then maximized and shown as the reveal does, is a
 *  pixel smaller in each direction there (measured under Xvfb: 1279×1023
 *  for a 1280×1024 work area), hence the pixel's margin. */
function openedMaximized(r: Awaited<ReturnType<typeof revealRecord>>) {
	if (expectedPlatform(process.env) === 'wayland') {
		expect(r.shape.maximized).toBe(true);
		return;
	}
	for (const side of ['width', 'height'] as const) {
		expect(r.shape[side]).toBeLessThanOrEqual(r.workArea[side]);
		expect(r.shape[side]).toBeGreaterThanOrEqual(r.workArea[side] - 1);
	}
}

/** Waits for the boot to be done: the page rendered, the splash closed
 *  by the boot, the app's window alone and on screen. Well inside the
 *  15 s after which a page that has not rendered leaves the splash stuck. */
async function bootDone(app: ElectronApplication) {
	await expect
		.poll(
			async () => {
				const r = await revealRecord(app);
				return r.ready.rendered && r.windows.length === 1 && !r.windows[0].splash && r.windows[0].visible;
			},
			{ timeout: 14_000 }
		)
		.toBe(true);
	expect((await splashState(app)).closed).toBe(true);
	return revealRecord(app);
}

/** How many launches the first test makes, at most, to find one whose
 *  hidden window needed the wake. */
const WAKE_ATTEMPTS = 5;

/**
 * On Wayland under `--disable-gpu`, not every launch's hidden window
 * needs the wake: in some, the page's rendered word arrives before the
 * wake is due. frameWake does not wake a window whose rendered word came
 * within FRAME_WAKE_MS (1.5 s) of its mounted one (lib/app-window.cjs).
 * So a record that is mounted, rendered and not woken means the page
 * drew by itself inside that bound. It proves nothing about the wake
 * either way. Such a launch is checked for exactly that, and the app is
 * launched again. The test fails if any launch did not draw, and if
 * none of WAKE_ATTEMPTS launches needed the wake, since then nothing has
 * shown that the wake opens a window that gets no frames.
 */
test('without GPU acceleration the window still opens: the boot completes and the splash hands over', async () => {
	const wayland = expectedPlatform(process.env) === 'wayland';
	const attempts = wayland ? WAKE_ATTEMPTS : 1;
	test.setTimeout(attempts * 30_000);
	for (let attempt = 1; attempt <= attempts; attempt += 1) {
		const { tmp, env } = profileEnv();
		const app = await launchPackagedApp(env, { profile: tmp, switches: ['--disable-gpu'] });
		try {
			const r = await bootDone(app);
			expect(r.ready).toEqual({ rendered: true, gaveUp: false, beforeReveal: true });
			expect(r.windows).toEqual([{ splash: false, visible: true }]);
			openedMaximized(r);
			// Xvfb keeps hidden windows ticking (see above): there is no wake
			// to look for.
			if (!wayland) return;
			expect(r.wake, 'this build records the wake').not.toBeNull();
			expect(r.wake?.mounted, 'the page said it mounted').toBe(true);
			// The hidden window got no frames, and the wake is what let its
			// page render.
			if (r.wake?.woken) return;
			// The page drew by itself before the wake was due (the rendered
			// word, checked above, came first).
			console.log(
				`reveal-without-frames: launch ${attempt} drew its first page before the wake was due; launching again`
			);
		} finally {
			await stopApp(app);
		}
	}
	throw new Error(
		`none of ${WAKE_ATTEMPTS} launches needed the wake: each hidden window drew its first page by itself, so nothing showed the wake opening one that gets no frames`
	);
});

/** Whether Chromium composites on the GPU in this run: only then does
 *  a hidden window get its frames on Wayland. X11 keeps them coming
 *  either way (CI's Xvfb has no GPU). */
async function hiddenWindowsGetFrames(app: ElectronApplication): Promise<boolean> {
	if (expectedPlatform(process.env) === 'x11') return true;
	const status = await app.evaluate(({ app: electronApp }) => electronApp.getGPUFeatureStatus());
	return String(status.gpu_compositing).startsWith('enabled');
}

test('where hidden windows get their frames the window is revealed from hidden, never woken', async () => {
	const { tmp, env } = profileEnv();
	const app = await launchPackagedApp(env, { profile: tmp });
	try {
		const r = await bootDone(app);
		expect(r.ready).toEqual({ rendered: true, gaveUp: false, beforeReveal: true });
		expect(r.wake.mounted).toBe(true);
		// A machine whose GPU Chromium cannot use (a VM) is the defect's own
		// condition even without --disable-gpu: there the wake is right.
		if (await hiddenWindowsGetFrames(app)) expect(r.wake.woken).toBe(false);
		expect(r.windows).toEqual([{ splash: false, visible: true }]);
		openedMaximized(r);
	} finally {
		await stopApp(app);
	}
});
