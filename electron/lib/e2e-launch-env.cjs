// The environment an e2e launch gives the packaged app
// (e2e/launch.ts, both launches): what the suite's shell holds, every
// proxy variable pointed at the refusing proxy so no request leaves
// the machine, and a test run's own variables over all of it. And the
// command-line switch that names the same proxy to Chromium.
//
// A test run's flags file is named by the launch's `flagsFile` option
// and by nothing else. A value inherited from the shell that runs the
// suite is dropped: it would switch the flags of a spec that never
// asked for any.
//
// Test infrastructure only; nothing in the app requires it.

const FLAGS_FILE = "ANI_GUI_TEST_FLAGS_FILE";

// The release a test-run backend counts the feature tips' windows at
// (backend/src/onboarding/mod.rs), named by the launch's
// `onboardingVersion` alone, for the same reason as the flags file.
const ONBOARDING_VERSION = "ANI_GUI_TEST_ONBOARDING_VERSION";

// The registry a test-run backend reads the feature tips from in place
// of the shipped one, so a spec can drive a tool no shipped tip uses
// (tests/fixtures/onboarding), named by the launch's
// `onboardingRegistry` alone, for the same reason.
const ONBOARDING_REGISTRY = "ANI_GUI_TEST_ONBOARDING_REGISTRY";

// Whether a test run reads the profile's Debug page flag overrides
// (backend/src/flags/overrides.rs), set by the launch's `flagOverrides`
// alone: a test run that does not ask settles as if none were saved.
const FLAG_OVERRIDES = "ANI_GUI_TEST_FLAG_OVERRIDES";

// Where a test-run backend asks the video sources' sites in place of
// the real ones (backend/src/sources/registry/stand_in.rs): one
// loopback origin per site, which a spec's own servers answer at
// (e2e/video-sites.ts), named by the launch's `videoSites` alone, for
// the same reason as the flags file.
const VIDEO_SITES = "ANI_GUI_TEST_VIDEO_SITES";

// Where a test-run backend asks AniList in place of its API
// (backend/src/meta/anilist_stand_in.rs): one loopback origin, which a
// spec's own server answers at (e2e/anilist-stand-in.ts), named by the
// launch's `anilist` alone, for the same reason as the flags file.
const ANILIST = "ANI_GUI_TEST_ANILIST";

/** What every test launch sets, whatever the spec passes: a test run
 *  (`ANI_GUI_UNATTENDED=1`). A boot that fails then exits instead of
 *  waiting on a dialog nobody reads (lib/boot-failure.cjs), and the
 *  backend takes its flags from the test (`ANI_GUI_TEST_FLAGS_FILE`, or
 *  the defaults) and never asks GitHub for the live file, so a flipped
 *  flag or a slow CDN cannot change a test's result
 *  (backend/src/flags/launch.rs). */
const TEST_RUN_ENV = Object.freeze({ ANI_GUI_UNATTENDED: "1" });

/** The proxy settings every test launch carries, pointing at `origin`:
 *  the backend's HTTP clients (reqwest) and the provider transport
 *  (curl) both read them, in either case. Loopback is exempt, so the
 *  backend still reaches a spec's own local servers (a media fixture,
 *  an upstream that never answers). Chromium is handed the proxy on
 *  its command line instead (proxySwitches), which leaves these
 *  variables unread. */
function proxyEnv(origin) {
  const env = {};
  for (const name of ["http_proxy", "https_proxy", "all_proxy"]) {
    env[name] = origin;
    env[name.toUpperCase()] = origin;
  }
  const loopback = "127.0.0.1,localhost,::1";
  env.no_proxy = loopback;
  env.NO_PROXY = loopback;
  return env;
}

/** The switches every test launch puts on Chromium's command line for
 *  the proxy at `origin`. Chromium reads the proxy variables too, but
 *  on a desktop whose own proxy settings it reads (GNOME, KDE and the
 *  desktops built on them) it takes those instead, and its requests
 *  went around the refusing proxy, unrecorded. A proxy named on the
 *  command line wins over both.
 *  Chromium sends loopback direct by itself, so the renderer still
 *  reaches its backend. */
function proxySwitches(origin) {
  return [`--proxy-server=${origin}`];
}

/** The app's environment: `env` without a flags file, an onboarding
 *  release or registry, the flag overrides switch, video site stand-ins
 *  or an AniList stand-in, the proxy at `proxyOrigin`, a test run's
 *  variables, and `flagsFile`, `onboardingVersion`,
 *  `onboardingRegistry`, `videoSites` and `anilist` when they are
 *  given, and the overrides switch when `flagOverrides` is true. */
function appEnv(
  env,
  {
    proxyOrigin,
    flagsFile,
    onboardingVersion,
    onboardingRegistry,
    flagOverrides,
    videoSites,
    anilist,
  } = {},
) {
  const {
    [FLAGS_FILE]: _dropped,
    [ONBOARDING_VERSION]: _droppedToo,
    [ONBOARDING_REGISTRY]: _droppedAlso,
    [FLAG_OVERRIDES]: _droppedAsWell,
    [VIDEO_SITES]: _droppedLikewise,
    [ANILIST]: _droppedThen,
    ...rest
  } = env ?? {};
  return {
    ...rest,
    ...(flagsFile === undefined ? {} : { [FLAGS_FILE]: flagsFile }),
    ...(onboardingVersion === undefined ? {} : { [ONBOARDING_VERSION]: onboardingVersion }),
    ...(onboardingRegistry === undefined ? {} : { [ONBOARDING_REGISTRY]: onboardingRegistry }),
    ...(flagOverrides === true ? { [FLAG_OVERRIDES]: "1" } : {}),
    ...(videoSites === undefined ? {} : { [VIDEO_SITES]: videoSites }),
    ...(anilist === undefined ? {} : { [ANILIST]: anilist }),
    ...proxyEnv(proxyOrigin),
    ...TEST_RUN_ENV,
  };
}

module.exports = { appEnv, proxySwitches, TEST_RUN_ENV };
