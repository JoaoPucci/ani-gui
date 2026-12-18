/**
 * A launch whose first page is late never reveals an empty window: 15 s
 * after the splash painted, the splash says the start is taking longer
 * than usual and offers Restart and Quit (lib/splash-stuck.cjs).
 *
 * The late page is real. Each test runs a copy of the packaged tree,
 * hard-linked from `dist-e2e/linux-unpacked/`, whose `resources/frontend/
 * build` holds a fixture page instead of the app's frontend
 * (e2e/fixtures/first-page/): one that never says it rendered, one
 * that says so 20 s after it loaded. Everything else — the splash, the
 * main process, the backend, the app:// handler — is the packaged
 * app's own, and nothing in it is told this is a test beyond what
 * every e2e launch sets (launch.ts).
 *
 * Restart's relaunch is checked as the person would see it: this
 * process exits, and a new one from the same tree starts and keeps
 * running, holding the single-instance lock rather than handing over to
 * the one that is exiting.
 *
 * Processes: a test signals only what it can prove it started. The
 * process Playwright launched is stopped through stopApp (launch.ts):
 * its own process group, while provably the app's. The
 * relaunched one is outside Playwright's reach, and outside this
 * test's process tree too: its parent exits, and it is reparented to
 * the session's subreaper, the user's service manager, which must
 * never be signalled. So it is never looked for in the process list
 * and its parent is never touched. It names itself: Chromium's
 * single-instance lock in the test's own temporary profile is a
 * symlink to `<host>-<pid>` of the process holding it. That pid is
 * signalled only after /proc/<pid>/exe shows it running this test's
 * own copy of the binary, and only that pid: its own quit stops its
 * backend.
 *
 * The profile goes only once the process groups recorded for either
 * process have emptied (removeWhenGone, launch.ts): the group each
 * leads, which its Chromium helpers share, and the one its backend
 * leads. Both outlive the main process: the helpers by moments, the
 * backend by as long as its own stop takes. Their ids are read from
 * /proc/<pid> while the main process runs (profileWriters), and are
 * only waited on.
 *
 * Everything the app could reach is the test's: HOME and the XDG
 * directories are a temporary directory, and the display is the run's
 * own — the private session tools/headless-wayland.sh starts locally,
 * with its own session bus, or CI's Xvfb — which the relaunched
 * process inherits.
 */
import { type ElectronApplication, type Page } from '@playwright/test';
import { expect, test } from './policy-guard';
import { execFileSync } from 'node:child_process';
import fs, { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
	backendOf,
	launchPackagedApp,
	packagedBinary,
	profileWriters,
	removeAfterExit,
	removeWhenGone,
	splashState,
	splashWindow,
	stopApp
} from './launch';

test.beforeAll(() => {
	if (!existsSync(packagedBinary)) {
		throw new Error(`prereq missing: ${packagedBinary}\nrun: cd electron && pnpm run package:e2e`);
	}
});

const copies = path.join(path.dirname(path.dirname(packagedBinary)), 'e2e-splash-stuck');

test.afterAll(() => {
	fs.rmSync(copies, { recursive: true, force: true });
});

/** A copy of the packaged tree whose first page is the fixture `page`;
 *  returns its launcher. Hard links, so it costs no space: the copy's
 *  frontend directory is removed (its links only) and written anew. */
function packagedWithPage(name: string, page: 'never' | 'late'): string {
	const root = path.join(copies, name);
	fs.rmSync(root, { recursive: true, force: true });
	fs.mkdirSync(copies, { recursive: true });
	execFileSync('cp', ['-al', path.dirname(packagedBinary), root]);
	const build = path.join(root, 'resources', 'frontend', 'build');
	fs.rmSync(build, { recursive: true, force: true });
	fs.cpSync(path.join(__dirname, 'fixtures', 'first-page', page), build, { recursive: true });
	return path.join(root, path.basename(packagedBinary));
}

/** Launches `binary` on the profile `tmp`. The tests remove the profile
 *  in their own teardown, once the app and anything it restarted have
 *  gone and the process groups recorded for them have emptied
 *  (removeWhenGone); a launch that never starts has no teardown to
 *  reach, so its profile is handed to the helper's removal here. */
async function launchOn(
	env: Parameters<typeof launchPackagedApp>[0],
	binary: string,
	tmp: string,
	cwd?: string
) {
	try {
		return await launchPackagedApp(env, { binary, cwd });
	} catch (err) {
		// A launch can fail after the app started, its backend then
		// stopping on its own: removed the way the helper removes a
		// profile it was given, which never throws over the launch's
		// error.
		removeAfterExit(tmp);
		throw err;
	}
}

/** A fresh profile, in `locale` when one is given. */
function profileEnv(locale?: string) {
	const tmp = path.join(os.tmpdir(), `ani-gui-splash-stuck-${process.pid}-${Date.now()}`);
	const config = path.join(tmp, 'config');
	if (locale) {
		fs.mkdirSync(path.join(config, 'ani-gui'), { recursive: true });
		fs.writeFileSync(path.join(config, 'ani-gui', 'config.toml'), `locale = "${locale}"\n`);
	}
	fs.mkdirSync(path.join(tmp, 'home'), { recursive: true });
	return {
		tmp,
		config,
		env: {
			...process.env,
			HOME: path.join(tmp, 'home'),
			XDG_STATE_HOME: path.join(tmp, 'state'),
			XDG_CONFIG_HOME: config,
			XDG_CACHE_HOME: path.join(tmp, 'cache'),
			XDG_DATA_HOME: path.join(tmp, 'data')
		}
	};
}

/** What the main process's windows are doing. */
function windows(app: ElectronApplication) {
	return app.evaluate(({ BrowserWindow }) =>
		BrowserWindow.getAllWindows()
			.filter((w) => !w.isDestroyed())
			.map((w) => ({
				splash: (w as unknown as Record<string, unknown>).aniGuiSplash === true,
				visible: w.isVisible(),
				onTop: w.isAlwaysOnTop()
			}))
	);
}

/** The stuck splash's text as it is drawn: none of it under 12px, the
 *  smallest size the app's type scale names (the splash is a page of
 *  its own and cannot read the scale, so the size is written here),
 *  and all of it inside the splash's window. Text nodes that are
 *  rendered and not transparent are read; the mark's drawing is not
 *  text. `line` and `buttons` are what the stuck state says: they have
 *  to be among what was read. */
async function assertReadable(splash: Page, at: string, line: string, buttons: string[]) {
	// The line and the buttons fade in.
	await expect(splash.locator('.status')).toHaveCSS('opacity', '1');
	await expect(splash.locator('.actions')).toHaveCSS('opacity', '1');
	const read = await splash.evaluate(() => {
		const small: string[] = [];
		const outside: string[] = [];
		const texts: string[] = [];
		const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode(); node; node = walker.nextNode()) {
			const text = node.textContent?.trim();
			const el = node.parentElement;
			if (!text || !el) continue;
			if (!el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
			texts.push(text);
			const size = parseFloat(getComputedStyle(el).fontSize);
			if (size < 12) small.push(`"${text}" at ${size}px`);
			const range = document.createRange();
			range.selectNodeContents(node);
			const box = range.getBoundingClientRect();
			if (
				box.left < 0 ||
				box.top < 0 ||
				box.right > window.innerWidth ||
				box.bottom > window.innerHeight
			) {
				outside.push(text);
			}
		}
		return { texts, small, outside };
	});
	expect(read.texts, `${at}: the line and the buttons were read`).toEqual(
		expect.arrayContaining([line, ...buttons])
	);
	expect.soft(read.small, `${at}: no text is drawn under 12px`).toEqual([]);
	expect.soft(read.outside, `${at}: no text leaves the splash's window`).toEqual([]);
}

/** The stuck state as the page shows it. */
async function stuckView(splash: Page) {
	return splash.evaluate(() => ({
		line: document.querySelector('.status')?.textContent,
		buttons: [...document.querySelectorAll('.actions button')].map((b) => b.textContent),
		label: document.querySelector('main')?.getAttribute('aria-label'),
		lang: document.documentElement.lang,
		late: document.querySelectorAll('.rail i.late').length
	}));
}

/** The app's focus ring as a computed `box-shadow` reads it, from the
 *  tokens (frontend/src/lib/design/tokens.css): 2px of the page's
 *  ground, then 2px of the ring's colour. */
function appRing(): string {
	const tokens = fs.readFileSync(
		path.join(__dirname, '..', '..', 'frontend', 'src', 'lib', 'design', 'tokens.css'),
		'utf8'
	);
	const rgb = (name: string) => {
		const hex = new RegExp(`${name}:\\s*#([0-9a-f]{6})\\b`, 'i').exec(tokens)?.[1];
		if (!hex) throw new Error(`${name} is not a six-digit colour in the tokens`);
		return `rgb(${[0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16)).join(', ')})`;
	};
	return `${rgb('--ink-000')} 0px 0px 0px 2px, ${rgb('--accent-ink')} 0px 0px 0px 4px`;
}

/** The ring the focused button draws: its outline, its shadow, and
 *  whether the ring's 4px reach stays inside the splash's window. */
const focusRing = (splash: Page) =>
	splash.evaluate(() => {
		const el = document.activeElement as HTMLElement;
		const style = getComputedStyle(el);
		const box = el.getBoundingClientRect();
		return {
			keyboard: el.matches(':focus-visible'),
			outline: style.outlineStyle,
			shadow: style.boxShadow,
			corner: style.borderTopLeftRadius,
			whole:
				box.left >= 4 &&
				box.top >= 4 &&
				box.right + 4 <= window.innerWidth &&
				box.bottom + 4 <= window.innerHeight
		};
	});

const focusedAct = (splash: Page) =>
	splash.evaluate(
		() =>
			(document.activeElement as HTMLElement | null)?.dataset?.act ??
			document.activeElement?.tagName
	);

/** The pid holding the app's single-instance lock in the profile under
 *  `config`, or null: Chromium's lock is a symlink to `<host>-<pid>`. */
function lockHolder(config: string): number | null {
	try {
		const target = fs.readlinkSync(path.join(config, 'ani-gui', 'SingletonLock'));
		const pid = Number(target.slice(target.lastIndexOf('-') + 1));
		return Number.isInteger(pid) && pid > 1 ? pid : null;
	} catch {
		return null;
	}
}

/** Whether `pid` is alive and running this test's own copy of the app
 *  (`binary`'s tree), by /proc/<pid>/exe. Nothing that fails this is
 *  ever signalled. */
function ours(pid: number | null | undefined, binary: string): pid is number {
	if (!Number.isInteger(pid) || (pid as number) <= 1) return false;
	try {
		// Both sides canonical, as launch.ts records the launched binary.
		return fs.readlinkSync(`/proc/${pid}/exe`) === fs.realpathSync(`${binary}.bin`);
	} catch {
		return false;
	}
}

/** The process groups that can write into the profile once the app
 *  process `pid` has gone (profileWriters), while it is ours; none
 *  otherwise. */
function writersOf(pid: number | null | undefined, binary: string): number[] {
	return ours(pid, binary) ? profileWriters(pid) : [];
}

/** Stop the app process `pid`, if it is ours: SIGTERM, which quits it
 *  the normal way (its backend with it), then SIGKILL to the same pid
 *  if it is still there and still ours. Never a group, a child or a
 *  parent. Returns the process groups that can still write into the
 *  profile after it (writersOf), read again every 100 ms for as long
 *  as it runs, so a backend it starts while it quits is among them
 *  unless it started in the last of those intervals. */
async function stopOurs(pid: number | null | undefined, binary: string): Promise<number[]> {
	if (!ours(pid, binary)) return [];
	const writers = new Set(profileWriters(pid));
	process.kill(pid, 'SIGTERM');
	for (let i = 0; i < 100 && ours(pid, binary); i++) {
		await new Promise((r) => setTimeout(r, 100));
		for (const group of writersOf(pid, binary)) writers.add(group);
	}
	if (ours(pid, binary)) process.kill(pid, 'SIGKILL');
	return [...writers];
}

test('a first page that never says it rendered: the splash offers Restart and Quit, and Quit ends the launch revealing nothing', async () => {
	test.setTimeout(90_000);
	const binary = packagedWithPage('never-en', 'never');
	const { tmp, config, env } = profileEnv();
	const app = await launchOn(env, binary, tmp);
	const pid = app.process().pid!;
	const exited = new Promise<number | null>((resolve) =>
		app.process().once('exit', (code) => resolve(code))
	);
	const writers = writersOf(pid, binary);
	try {
		const splash = await splashWindow(app);
		const seenAt = Date.now();
		const actions = splash.locator('.actions');
		await expect(actions).toBeHidden();
		await expect(actions).toBeVisible({ timeout: 30_000 });
		// The backend is spawned before the boot waits for its handshake,
		// long before the stuck state.
		writers.push(...writersOf(pid, binary));
		// 15 s from the paint, which was before the splash could be found.
		expect(Date.now() - seenAt).toBeGreaterThan(12_000);
		expect(await stuckView(splash)).toEqual({
			line: 'Taking longer than usual to start.',
			buttons: ['Restart', 'Quit'],
			label: 'ani-gui is starting',
			lang: 'en',
			late: 1
		});
		await assertReadable(splash, 'en', 'Taking longer than usual to start.', ['Restart', 'Quit']);
		await expect(splash.getByRole('button', { name: 'Restart' })).toBeVisible();
		await expect(splash.getByRole('button', { name: 'Quit' })).toBeVisible();
		// The splash no longer sits above everything; the app's window is
		// still hidden, and stays so.
		expect(await windows(app)).toEqual(
			expect.arrayContaining([
				{ splash: true, visible: true, onTop: false },
				{ splash: false, visible: false, onTop: false }
			])
		);
		expect(await splashState(app)).toMatchObject({ stuck: true, choice: null, steps: 2 });

		// Nothing is focused for the person; Tab reaches Restart, then
		// Quit; Escape does nothing.
		expect(await focusedAct(splash)).toBe('BODY');
		await splash.keyboard.press('Tab');
		expect(await focusedAct(splash)).toBe('restart');
		// Each shows the app's focus ring, the one every control of the
		// app shows, whole inside the splash's window; not one of its own.
		// The corner is the one the app gives a focused control.
		const ring = {
			keyboard: true,
			outline: 'none',
			shadow: appRing(),
			corner: '2px',
			whole: true
		};
		expect.soft(await focusRing(splash), 'Restart, focused').toEqual(ring);
		await splash.keyboard.press('Tab');
		expect(await focusedAct(splash)).toBe('quit');
		expect.soft(await focusRing(splash), 'Quit, focused').toEqual(ring);
		// In a forced-colours theme a shadow is not drawn: the ring is an
		// outline in the theme's own text colour.
		await splash.emulateMedia({ forcedColors: 'active' });
		const forced = await focusRing(splash);
		expect.soft(forced.outline, 'Quit, focused, forced colours: an outline').toBe('solid');
		await splash.emulateMedia({ forcedColors: 'none' });
		await splash.keyboard.press('Escape');
		// Past 15 s from the app window's creation too whenever the
		// backend and the flags took under about four seconds after the
		// paint, as they do in a test run.
		await splash.waitForTimeout(4_000);
		expect(ours(pid, binary)).toBe(true);
		// Still the stuck splash, and the app's window still hidden, well
		// past the 15 s from the window's creation that used to reveal it.
		expect(await windows(app)).toEqual(
			expect.arrayContaining([
				{ splash: true, visible: true, onTop: false },
				{ splash: false, visible: false, onTop: false }
			])
		);
		expect(await windows(app)).toHaveLength(2);

		// Enter on Quit: the launch ends as closing the splash ends it.
		// A button acts on Enter's keydown, so the page closes before the
		// key comes back up, and the press reports its page gone; the exit
		// below is the check.
		await splash.keyboard.press('Enter').catch((err) => {
			if (!String(err).includes('has been closed')) throw err;
		});
		expect(await exited).toBe(0);
		// Nothing started again: no process of this tree took the lock.
		await new Promise((r) => setTimeout(r, 3_000));
		expect(ours(lockHolder(config), binary)).toBe(false);
	} finally {
		writers.push(...writersOf(pid, binary));
		// A stop that refuses (lib/own-group.cjs) fails the test, but the
		// rest of the cleanup still runs.
		try {
			await stopApp(app);
		} finally {
			writers.push(...(await stopOurs(lockHolder(config), binary)));
			await removeWhenGone(tmp, writers);
		}
	}
});

test('the stuck splash is whole in Russian, whose buttons are the widest', async () => {
	// The two buttons share a column 180px wide. In Russian they are the
	// widest of the four languages, and where the face makes them wider
	// than the column they sit one over the other: the splash is then at
	// its tallest. Its text has to stay readable and inside the window.
	test.setTimeout(90_000);
	const binary = packagedWithPage('never-ru', 'never');
	const { tmp, config, env } = profileEnv('ru');
	const app = await launchOn(env, binary, tmp);
	const pid = app.process().pid!;
	const exited = new Promise<number | null>((resolve) =>
		app.process().once('exit', (code) => resolve(code))
	);
	const writers = writersOf(pid, binary);
	try {
		const splash = await splashWindow(app);
		await expect(splash.locator('.actions')).toBeVisible({ timeout: 30_000 });
		writers.push(...writersOf(pid, binary));
		await assertReadable(splash, 'ru', 'Запуск идёт дольше обычного.', ['Перезапустить', 'Выйти']);
		// Neither button lies over the other, on one row or on two.
		const boxes = await splash.evaluate(() =>
			[...document.querySelectorAll('.actions button')].map((b) => {
				const r = b.getBoundingClientRect();
				return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
			})
		);
		expect(boxes).toHaveLength(2);
		const [restart, quit] = boxes;
		expect(
			quit.left >= restart.right || quit.top >= restart.bottom,
			'Quit is beside Restart or under it'
		).toBe(true);
		// Quit, by the keyboard, ends the launch as in the first test.
		await splash.keyboard.press('Tab');
		await splash.keyboard.press('Tab');
		expect(await focusedAct(splash)).toBe('quit');
		await splash.keyboard.press('Enter').catch((err) => {
			if (!String(err).includes('has been closed')) throw err;
		});
		expect(await exited).toBe(0);
	} finally {
		writers.push(...writersOf(pid, binary));
		try {
			await stopApp(app);
		} finally {
			writers.push(...(await stopOurs(lockHolder(config), binary)));
			await removeWhenGone(tmp, writers);
		}
	}
});

test('Restart, in the app’s language, starts the app again: this process exits and a new one takes over', async () => {
	test.setTimeout(90_000);
	const binary = packagedWithPage('never-pt', 'never');
	const { tmp, config, env } = profileEnv('pt-BR');
	const app = await launchOn(env, binary, tmp);
	const pid = app.process().pid!;
	const exited = new Promise<number | null>((resolve) =>
		app.process().once('exit', (code) => resolve(code))
	);
	let relaunched: number | null = null;
	const writers = writersOf(pid, binary);
	try {
		const splash = await splashWindow(app);
		await expect(splash.locator('.actions')).toBeVisible({ timeout: 30_000 });
		writers.push(...writersOf(pid, binary));
		expect(await stuckView(splash)).toEqual({
			line: 'Está demorando mais que o normal.',
			buttons: ['Reiniciar', 'Sair'],
			label: 'O ani-gui está iniciando',
			lang: 'pt-BR',
			late: 1
		});
		await assertReadable(splash, 'pt-BR', 'Está demorando mais que o normal.', [
			'Reiniciar',
			'Sair'
		]);
		expect(lockHolder(config)).toBe(pid);
		await splash.getByRole('button', { name: 'Reiniciar' }).click();
		expect(await exited).toBe(0);
		// A new process of this tree holds the lock.
		await expect
			.poll(
				() => {
					const holder = lockHolder(config);
					relaunched = holder !== pid && ours(holder, binary) ? holder : null;
					return relaunched !== null;
				},
				{ timeout: 15_000 }
			)
			.toBe(true);
		// It leads a process group of its own, which the teardown waits
		// on for its helpers (profileWriters): Electron's relaunch starts
		// it so, and a relaunch that did not would leave them unwaited.
		expect(writersOf(relaunched, binary)).toContain(relaunched);
		// And keeps it: it did not hand over to the process that was
		// exiting and quit at once.
		await new Promise((resolve) => setTimeout(resolve, 5_000));
		expect(lockHolder(config)).toBe(relaunched);
		expect(ours(relaunched, binary)).toBe(true);
	} finally {
		writers.push(...writersOf(pid, binary));
		writers.push(...(await stopOurs(relaunched, binary)));
		try {
			await stopApp(app);
		} finally {
			// A relaunch that took the lock after the poll gave up is still
			// this test's: the lock in its own profile names it.
			writers.push(...(await stopOurs(lockHolder(config), binary)));
			await removeWhenGone(tmp, writers);
		}
	}
});

/** The environment `pid` was started with, from /proc/<pid>/environ. Only
 *  for a process that does not set its own title: the app does
 *  (process.title in main.js), over the same memory, so an app process
 *  reads as empty. */
function startedEnv(pid: number): NodeJS.Dict<string> {
	const env: NodeJS.Dict<string> = {};
	for (const e of fs.readFileSync(`/proc/${pid}/environ`, 'utf-8').split('\0')) {
		const at = e.indexOf('=');
		if (at > 0) env[e.slice(0, at)] = e.slice(at + 1);
	}
	return env;
}

test('Restart starts the new instance with the user’s desktop environment, in the same directory', async () => {
	// Electron rewrites this process's desktop to Unity (lib/child-env.cjs).
	// Started from that environment, the new instance's Electron would
	// keep Unity as the session's desktop (ORIGINAL_XDG_CURRENT_DESKTOP)
	// and hand it to everything it starts. Its own environment cannot be
	// read from outside (startedEnv), so it is read off what it starts,
	// its backend: rebuilt by the new instance from what it was started
	// with, it holds the session's desktop and nothing Electron added only
	// when the new instance was started with the user's environment.
	test.setTimeout(90_000);
	const binary = packagedWithPage('never-desktop', 'never');
	const { tmp, config, env } = profileEnv();
	const userEnv: NodeJS.ProcessEnv = { ...env, XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' };
	const injected = [
		'ORIGINAL_XDG_CURRENT_DESKTOP',
		'CHROME_DESKTOP',
		'GDK_BACKEND',
		'NO_AT_BRIDGE'
	];
	for (const name of injected) delete userEnv[name];
	// Started in a directory of its own, not the runner's, so the new
	// instance being in it says the restart kept it.
	const cwd = fs.realpathSync(tmp);
	const app = await launchOn(userEnv, binary, tmp, cwd);
	const pid = app.process().pid!;
	const exited = new Promise<number | null>((resolve) =>
		app.process().once('exit', (code) => resolve(code))
	);
	let relaunched: number | null = null;
	const writers = writersOf(pid, binary);
	try {
		const splash = await splashWindow(app);
		await expect(splash.locator('.actions')).toBeVisible({ timeout: 30_000 });
		writers.push(...writersOf(pid, binary));
		// The condition: this process's own environment is Electron's.
		const own = await app.evaluate(() => ({ ...process.env }));
		expect(own.XDG_CURRENT_DESKTOP).toBe('Unity');
		expect(own.GDK_BACKEND).toBeTruthy();
		expect(fs.readlinkSync(`/proc/${pid}/cwd`)).toBe(cwd);
		await splash.getByRole('button', { name: 'Restart' }).click();
		expect(await exited).toBe(0);
		await expect
			.poll(
				() => {
					const holder = lockHolder(config);
					relaunched = holder !== pid && ours(holder, binary) ? holder : null;
					return relaunched !== null;
				},
				{ timeout: 15_000 }
			)
			.toBe(true);
		expect(fs.readlinkSync(`/proc/${relaunched}/cwd`)).toBe(cwd);
		// It leads a process group of its own (see the test before).
		expect(writersOf(relaunched, binary)).toContain(relaunched);
		let backend: number | null = null;
		await expect.poll(() => (backend = backendOf(relaunched!)), { timeout: 30_000 }).not.toBeNull();
		const started = startedEnv(backend!);
		expect(started.XDG_CURRENT_DESKTOP).toBe('ubuntu:GNOME');
		for (const name of injected) expect(started[name], name).toBeUndefined();
		expect(started.XDG_CONFIG_HOME).toBe(config);
	} finally {
		writers.push(...writersOf(pid, binary));
		writers.push(...(await stopOurs(relaunched, binary)));
		try {
			await stopApp(app);
		} finally {
			writers.push(...(await stopOurs(lockHolder(config), binary)));
			await removeWhenGone(tmp, writers);
		}
	}
});

test('a first page that renders after the stuck state hands over as usual: the window is revealed and the splash goes', async () => {
	test.setTimeout(90_000);
	const binary = packagedWithPage('late', 'late');
	const { tmp, env } = profileEnv();
	const app = await launchOn(env, binary, tmp);
	const pid = app.process().pid!;
	const writers = writersOf(pid, binary);
	try {
		const splash = await splashWindow(app);
		await expect(splash.locator('.actions')).toBeVisible({ timeout: 30_000 });
		writers.push(...writersOf(pid, binary));
		await expect
			.poll(async () => JSON.stringify(await windows(app)), { timeout: 30_000 })
			.toBe(JSON.stringify([{ splash: false, visible: true, onTop: false }]));
		expect(await splashState(app)).toMatchObject({
			stuck: true,
			choice: null,
			closed: true,
			steps: 3
		});
		const ready = await app.evaluate(() => {
			const main = (process as unknown as { mainModule: NodeJS.Module }).mainModule;
			return main.require('./lib/app-window.cjs').lastAppReady();
		});
		expect(ready).toEqual({ rendered: true, gaveUp: false, beforeReveal: true });
	} finally {
		writers.push(...writersOf(pid, binary));
		try {
			await stopApp(app);
		} finally {
			await removeWhenGone(tmp, writers);
		}
	}
});
