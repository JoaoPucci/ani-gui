// Electron preload — bridges main → renderer with contextIsolation on.
//
// The backend's localhost URLs cross the bridge: the API's, which the
// main process discovered at startup and passed via
// `webPreferences.additionalArguments` as
// `--ani-gui-api-base=http://127.0.0.1:<port>` and which is parsed here
// into `window.aniGui.apiBase`, and its other lanes, parsed further
// down into `window.aniGui.lanes`.
//
// The frontend's `lib/api.ts > apiBase()` checks `window.aniGui.apiBase`
// first; once this value is present, all `fetch()` calls land on the
// Rust sidecar.

'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const flag = '--ani-gui-api-base=';
const arg = process.argv.find((a) => a.startsWith(flag));
const apiBase = arg ? arg.slice(flag.length) : null;

if (!apiBase) {
	console.error('[preload] no --ani-gui-api-base flag — renderer will fail to reach the backend');
}

// Capture the locale main.js read from config.toml so the renderer
// can flip Paraglide directly at boot (see src/hooks.client.ts).
// Previous design relayed through localStorage and raced Paraglide's
// bootstrap; the renderer now reads `window.aniGui.configLocale`
// from the contextBridge below and calls setLocale before any
// `m.foo()` evaluates. Missing flag → null → renderer falls back to
// Paraglide's own resolution.
const localeFlag = '--ani-gui-locale=';
const localeArg = process.argv.find((a) => a.startsWith(localeFlag));
const configLocale = localeArg ? localeArg.slice(localeFlag.length) : null;

// Per-process random secret printed by the backend at startup. The
// backend answers its API only to requests carrying it as the
// `x-ani-gui-internal-secret` header: the renderer sets it, and the
// main process adds it where an element cannot set a header
// (frontend/src/lib/backend/secret.ts, lib/secret-header.cjs). A page
// in a browser cannot guess 32 bytes of entropy.
//
// It is asked of the main process here, once, synchronously, so the
// page has it before its first request. It never travels on the
// command line, which other local programs can read. Main answers only
// the app's own page in the app's window (lib/secret-handoff.cjs, whose
// channel this names); any other page gets null, as does a call that
// fails.
function askSecret() {
	try {
		const answer = ipcRenderer.sendSync('ani-gui:internal-secret');
		return typeof answer === 'string' && answer.length > 0 ? answer : null;
	} catch {
		return null;
	}
}
const internalSecret = askSecret();

// The backend's other loopback origins, one per class of traffic —
// `--ani-gui-lane-<name>=<origin>`, one flag per lane (see
// lib/window-args.cjs, which writes them). Each spends a connection
// budget of its own, so a request that holds a socket for as long as a
// provider takes never queues the rest behind it. A window opened with
// none has an empty map, and the renderer reaches everything at
// apiBase.
const laneFlag = /^--ani-gui-lane-([a-z]+)=(\S+)$/;
const lanes = {};
for (const a of process.argv) {
	const lane = laneFlag.exec(a);
	if (lane) lanes[lane[1]] = lane[2];
}

// The launch's remote flags, decided by the backend before this window
// opened and fixed for the session: `--ani-gui-flags=` carries them as
// URI-encoded JSON, `--ani-gui-flags-origin=` where they came from (see
// lib/window-args.cjs). Anything but a flat object of booleans and
// strings counts as none, and every flag then takes its default.
const flagsFlag = '--ani-gui-flags=';
const flagsOriginFlag = '--ani-gui-flags-origin=';
function readFlags() {
	const a = process.argv.find((x) => x.startsWith(flagsFlag));
	if (!a) return {};
	try {
		const v = JSON.parse(decodeURIComponent(a.slice(flagsFlag.length)));
		if (typeof v !== 'object' || v === null || Array.isArray(v)) return {};
		const scalar = (x) => typeof x === 'boolean' || typeof x === 'string';
		return Object.values(v).every(scalar) ? v : {};
	} catch {
		return {};
	}
}
const flags = Object.freeze(readFlags());
const flagsOriginArg = process.argv.find((a) => a.startsWith(flagsOriginFlag));
const flagsOrigin = flagsOriginArg
	? decodeURIComponent(flagsOriginArg.slice(flagsOriginFlag.length))
	: null;

// The renderer's word that its first page has rendered, which the
// window's reveal waits for (lib/app-window.cjs). Sent once. The
// mounted word comes before it, needing no frame: a hidden window whose
// rendered word does not follow it soon is mapped so it gets frames
// (lib/app-window.cjs frameWake). Sent once too.
let appReadySent = false;
let appMountedSent = false;

contextBridge.exposeInMainWorld('aniGui', {
	appMounted() {
		if (appMountedSent) return;
		appMountedSent = true;
		ipcRenderer.send('ani-gui:app-mounted');
	},
	appReady() {
		if (appReadySent) return;
		appReadySent = true;
		ipcRenderer.send('ani-gui:app-ready');
	},
	apiBase,
	internalSecret,
	lanes,
	flags,
	flagsOrigin,

	// Surface `process.platform` so renderer-side UI can tailor copy
	// per OS (Windows installer vs Linux package manager vs macOS
	// Homebrew). Values match Node's `process.platform`: 'win32',
	// 'linux', 'darwin', 'freebsd', etc.
	platform: process.platform,

	// Native folder picker — opens an OS dialog, returns the chosen
	// absolute path or `null` on cancel. The renderer's download
	// confirmation modal calls this when the user clicks "Browse…".
	async pickDirectory(options) {
		return ipcRenderer.invoke('ani-gui:pick-directory', options || {});
	},

	// Native file picker — same shape as pickDirectory but for a
	// single file. The settings page uses this to let the user point
	// at the external player's or Syncplay's program when the lookup
	// can't find it. `options`
	// supports `{ title, defaultPath, filters }` where `filters` is
	// the Electron OpenDialog filter shape:
	//   [{ name: "Executables", extensions: ["exe"] }]
	async pickFile(options) {
		return ipcRenderer.invoke('ani-gui:pick-file', options || {});
	},

	// Open the OS file manager at the given directory. Used by the
	// download dock and the completion toast's "Reveal in folder"
	// button. Returns `true` on success, `false` if the path didn't
	// resolve.
	async revealInFolder(dirPath) {
		return ipcRenderer.invoke('ani-gui:reveal-in-folder', dirPath);
	},

	// Read the CURRENT locale from config.toml synchronously. Re-reads
	// the file every call (main.js handler) so a renderer reload
	// after a Settings change sees the just-persisted value — the
	// static `configLocale` snapshot taken at window-creation time is
	// frozen and would silently revert the user's pick on reload.
	// Returns null when no config or no `locale` key. Used at boot
	// by `src/hooks.client.ts`.
	getConfigLocale() {
		return ipcRenderer.sendSync('ani-gui:read-config-locale');
	},

	// Push the renderer's current active-download count to main so
	// the close handler can decide whether to prompt the user before
	// quitting. Fire-and-forget — main caches the latest value and
	// reads it synchronously at close time. Called from the layout's
	// download-store effect; no return value needed.
	notifyActiveDownloads(count) {
		ipcRenderer.send('ani-gui:active-downloads', count);
	},

	// The Settings writes the renderer still has to send: a typed
	// value's write waiting, or a write out. Main holds the window's
	// close while they are, asks the renderer to flush, and closes once
	// it answers or its bound passes (lib/settings-flush.cjs).
	settings: {
		pending(flag) {
			ipcRenderer.send('ani-gui:settings:pending', flag === true);
		},
		onFlush(flush) {
			ipcRenderer.on('ani-gui:settings:flush', async (_event, seq) => {
				try {
					await flush();
				} catch (err) {
					// Main lets the close go on the answer either way.
					console.error('[preload] settings flush failed', err);
				}
				ipcRenderer.send('ani-gui:settings:flushed', seq);
			});
		}
	},

	// Open an https URL in the OS browser. Used by the /account
	// page's Privacy Policy link. Main's handler rejects non-http(s)
	// schemes so a compromised renderer can't redirect to file://.
	openExternal(url) {
		return ipcRenderer.invoke('ani-gui:open-external', url);
	},

	// Window controls for the custom frameless titlebar. The renderer
	// draws its own minimize/maximize/close (Electron is frameless so the
	// OS doesn't), and these relay the intent to the main process.
	// `isMaximized()` is sync so the button paints the right icon on first
	// render; `onMaximizeChange` keeps it live as the WM maximizes/restores
	// out from under us. Returns an unsubscribe fn.
	windowControls: {
		minimize() {
			ipcRenderer.send('ani-gui:window:minimize');
		},
		toggleMaximize() {
			ipcRenderer.send('ani-gui:window:toggle-maximize');
		},
		close() {
			ipcRenderer.send('ani-gui:window:close');
		},
		isMaximized() {
			return ipcRenderer.sendSync('ani-gui:window:is-maximized');
		},
		onMaximizeChange(cb) {
			const listener = (_e, isMax) => cb(Boolean(isMax));
			ipcRenderer.on('ani-gui:window:maximize-changed', listener);
			return () => ipcRenderer.removeListener('ani-gui:window:maximize-changed', listener);
		}
	},

	// Account integration surface. Mirrors the lifecycle documented in
	// .planning/account-integration.md §3.3 / §3.4:
	//
	//   1. account.openOAuth({authUrl}) → opens browser, waits for
	//      callback, resolves to {ok:true, code, state} or
	//      {ok:false, kind:'port_busy'|'timeout'|'cancelled'|...}.
	//   2. account.setToken(provider, payload) → safeStorage-encrypts
	//      the payload (`{access_token, refresh_token, expires_at_epoch_s,
	//      user_id}`) and writes to disk.
	//   3. account.getToken(provider) → read + decrypt; resolves to
	//      {ok:true, payload} or {ok:false, kind:'not_found'|...}.
	//   4. account.clearToken(provider) → drops the persisted file.
	//
	// Every call here is asynchronous. `getToken` was once synchronous,
	// and a keyring waiting on its unlock prompt then held the
	// renderer's thread as well as the main process's: the first page
	// never rendered.
	account: {
		openOAuth(args) {
			return ipcRenderer.invoke('ani-gui:account:open-oauth', args);
		},
		cancelOAuth() {
			return ipcRenderer.invoke('ani-gui:account:cancel-oauth');
		},
		setToken(provider, payload) {
			return ipcRenderer.invoke('ani-gui:account:set-token', { provider, payload });
		},
		getToken(provider) {
			return ipcRenderer.invoke('ani-gui:account:get-token', provider);
		},
		clearToken(provider) {
			return ipcRenderer.invoke('ani-gui:account:clear-token', provider);
		}
	}
});
