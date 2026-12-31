// The environment an e2e launch gives the packaged app. A test run's
// flags file is named by the launch's own option and nothing else: a
// value inherited from the shell that runs the suite would switch the
// app's flags for a spec that never asked, so every launch drops it,
// the Playwright launch and the spawned one alike (e2e/launch.ts).

const test = require("node:test");
const assert = require("node:assert/strict");
const fc = require("fast-check");

const { appEnv, proxySwitches } = require("./e2e-launch-env.cjs");

const ORIGIN = "http://127.0.0.1:9";

test("a flags file inherited from the shell does not reach the app", () => {
  const env = appEnv({ PATH: "/bin", ANI_GUI_TEST_FLAGS_FILE: "/tmp/shell.json" }, { proxyOrigin: ORIGIN });
  assert.equal("ANI_GUI_TEST_FLAGS_FILE" in env, false);
  assert.equal(env.PATH, "/bin");
});

test("the launch's own flags file is the one the app reads", () => {
  const env = appEnv(
    { ANI_GUI_TEST_FLAGS_FILE: "/tmp/shell.json" },
    { proxyOrigin: ORIGIN, flagsFile: "/tmp/spec.json" }
  );
  assert.equal(env.ANI_GUI_TEST_FLAGS_FILE, "/tmp/spec.json");
});

test("every proxy variable names the refusing proxy, and loopback goes direct", () => {
  const env = appEnv({ http_proxy: "http://elsewhere" }, { proxyOrigin: ORIGIN });
  for (const name of ["http_proxy", "https_proxy", "all_proxy"]) {
    assert.equal(env[name], ORIGIN);
    assert.equal(env[name.toUpperCase()], ORIGIN);
  }
  assert.equal(env.no_proxy, "127.0.0.1,localhost,::1");
  assert.equal(env.NO_PROXY, "127.0.0.1,localhost,::1");
});

test("a test run's environment is set over the inherited one", () => {
  const env = appEnv({ ANI_GUI_UNATTENDED: "0" }, { proxyOrigin: ORIGIN });
  assert.equal(env.ANI_GUI_UNATTENDED, "1");
});

test("whatever the shell holds, only the launch's option names a flags file", () => {
  fc.assert(
    fc.property(
      fc.dictionary(fc.string({ minLength: 1, maxLength: 12 }), fc.string({ maxLength: 12 })),
      fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
      fc.option(fc.string({ maxLength: 12 }), { nil: undefined }),
      (shell, inherited, flagsFile) => {
        const env = { ...shell };
        if (inherited !== undefined) env.ANI_GUI_TEST_FLAGS_FILE = inherited;
        const out = appEnv(env, { proxyOrigin: ORIGIN, flagsFile });
        assert.equal(out.ANI_GUI_TEST_FLAGS_FILE, flagsFile);
      }
    )
  );
});

test("an onboarding release inherited from the shell does not reach the app", () => {
  const env = appEnv({ ANI_GUI_TEST_ONBOARDING_VERSION: "0.19.0" }, { proxyOrigin: ORIGIN });
  assert.equal("ANI_GUI_TEST_ONBOARDING_VERSION" in env, false);
});

test("the launch's own onboarding release is the one the app counts tips at", () => {
  const env = appEnv(
    { ANI_GUI_TEST_ONBOARDING_VERSION: "0.30.0" },
    { proxyOrigin: ORIGIN, onboardingVersion: "0.19.0" }
  );
  assert.equal(env.ANI_GUI_TEST_ONBOARDING_VERSION, "0.19.0");
});

test("an onboarding registry inherited from the shell does not reach the app", () => {
  const env = appEnv({ ANI_GUI_TEST_ONBOARDING_REGISTRY: "/elsewhere.json" }, { proxyOrigin: ORIGIN });
  assert.equal("ANI_GUI_TEST_ONBOARDING_REGISTRY" in env, false);
});

test("the launch's own onboarding registry is the one the app reads its tips from", () => {
  const env = appEnv(
    { ANI_GUI_TEST_ONBOARDING_REGISTRY: "/elsewhere.json" },
    { proxyOrigin: ORIGIN, onboardingRegistry: "/fixtures/tools.json" }
  );
  assert.equal(env.ANI_GUI_TEST_ONBOARDING_REGISTRY, "/fixtures/tools.json");
});

test("a flag overrides switch inherited from the shell does not reach the app", () => {
  const env = appEnv({ ANI_GUI_TEST_FLAG_OVERRIDES: "1" }, { proxyOrigin: ORIGIN });
  assert.equal("ANI_GUI_TEST_FLAG_OVERRIDES" in env, false);
});

test("a launch that asks for the profile's flag overrides has the app read them", () => {
  const env = appEnv({}, { proxyOrigin: ORIGIN, flagOverrides: true });
  assert.equal(env.ANI_GUI_TEST_FLAG_OVERRIDES, "1");
  const not = appEnv({ ANI_GUI_TEST_FLAG_OVERRIDES: "1" }, { proxyOrigin: ORIGIN, flagOverrides: false });
  assert.equal("ANI_GUI_TEST_FLAG_OVERRIDES" in not, false);
});

test("video site stand-ins inherited from the shell do not reach the app", () => {
  const env = appEnv(
    { ANI_GUI_TEST_VIDEO_SITES: "megaplay=http://127.0.0.1:1" },
    { proxyOrigin: ORIGIN }
  );
  assert.equal("ANI_GUI_TEST_VIDEO_SITES" in env, false);
});

test("the launch's own video site stand-ins are the ones the app asks", () => {
  const named = "megaplay=http://127.0.0.1:1,zokoanime=http://127.0.0.1:2,hianime=http://127.0.0.1:3";
  const env = appEnv(
    { ANI_GUI_TEST_VIDEO_SITES: "megaplay=http://127.0.0.1:9" },
    { proxyOrigin: ORIGIN, videoSites: named }
  );
  assert.equal(env.ANI_GUI_TEST_VIDEO_SITES, named);
});

test("an AniList stand-in inherited from the shell does not reach the app", () => {
  const env = appEnv({ ANI_GUI_TEST_ANILIST: "http://127.0.0.1:1" }, { proxyOrigin: ORIGIN });
  assert.equal("ANI_GUI_TEST_ANILIST" in env, false);
});

test("the launch's own AniList stand-in is the one the app asks", () => {
  const env = appEnv(
    { ANI_GUI_TEST_ANILIST: "http://127.0.0.1:9" },
    { proxyOrigin: ORIGIN, anilist: "http://127.0.0.1:2" }
  );
  assert.equal(env.ANI_GUI_TEST_ANILIST, "http://127.0.0.1:2");
});

// Chromium reads the proxy variables too, except on a desktop whose
// own proxy settings it reads instead (GNOME, KDE and the desktops
// built on them), where its requests went around the refusing proxy,
// unrecorded. Its command line names the proxy as well: a command-line
// proxy wins over both. Chromium sends loopback direct by itself, so
// the renderer still reaches its backend.
test("Chromium is handed the refusing proxy on its command line", () => {
  assert.deepEqual(proxySwitches(ORIGIN), [`--proxy-server=${ORIGIN}`]);
});

test("whichever port the proxy listens on, Chromium is handed that proxy and no other switch", () => {
  fc.assert(
    fc.property(fc.integer({ min: 1, max: 65535 }), (port) => {
      const origin = `http://127.0.0.1:${port}`;
      assert.deepEqual(proxySwitches(origin), [`--proxy-server=${origin}`]);
    })
  );
});
