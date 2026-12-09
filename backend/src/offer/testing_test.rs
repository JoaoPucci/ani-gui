//! A state for the tests of the offer and of the catalogue's reads
//! behind it: Kitsu at a stub, the cache in memory, and the launch's
//! flags as the test decides them.

use std::sync::Arc;

use crate::app::AppState;
use crate::flags::FlagStore;
use crate::scratch::Scratch;

/// Nothing listens here: a read that reaches it fails at once, and
/// never reaches the network.
pub(crate) const NOWHERE: &str = "http://127.0.0.1:1";

/// A state asking Kitsu at `kitsu`, whose launch decided `flags`. Its
/// providers are the test builds' stand-ins, so nothing in it names or
/// reaches a real site, and its clients are [`crate::offline::client`]:
/// a read of a host the test does not serve fails here.
pub(crate) fn state(kitsu: &str, flags: FlagStore) -> Scratch<Arc<AppState>> {
    state_providing(kitsu, flags, crate::provider_set::ProviderSet::for_tests())
}

/// [`state`] whose resolver walks `providers`: a test that stands a
/// table in for a site hands it in here.
pub(crate) fn state_providing(
    kitsu: &str,
    flags: FlagStore,
    providers: crate::provider_set::ProviderSet,
) -> Scratch<Arc<AppState>> {
    let dirs = crate::scratch::dir();
    let state = Arc::new(AppState {
        secret: crate::proxy::AppSecret::random(),
        sessions: crate::proxy::SessionTable::new(),
        proxy_http: crate::offline::client(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: crate::offline::client(),
        proxy_origin: crate::proxy::ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: dirs.history(),
        providers,
        image_cache_dir: dirs.images(),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: crate::meta::kitsu::KitsuClient::with_base(crate::offline::client(), kitsu),
        config_path: dirs.config(),
        state_dir: dirs.state(),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        flags,
    });
    dirs.hold(state)
}

/// [`state`] with the rollout switch `on` or off.
pub(crate) fn state_switched(kitsu: &str, on: bool) -> Scratch<Arc<AppState>> {
    state(kitsu, crate::offer::mode::decided(on))
}

/// A test state's clients fail a read of a named host here, at once,
/// as a machine with no network does: no proxy from the environment is
/// asked, and no name resolves. A read the test serves is at loopback.
#[tokio::test]
async fn a_test_states_reads_stay_on_this_machine() {
    let state = state(NOWHERE, crate::offer::mode::decided(true));
    for (which, client) in [("proxy", &state.proxy_http), ("meta", &state.meta_http)] {
        let err = client
            .get("https://cdn.invalid/a-show/master.m3u8")
            .send()
            .await
            .expect_err("nothing answers a named host");
        assert_eq!(
            crate::scraper::dns_failure::reqwest_unresolved_host(&err).as_deref(),
            Some("cdn.invalid"),
            "{which}: {err:?}"
        );
    }
}
