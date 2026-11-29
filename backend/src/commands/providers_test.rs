//! The failover orchestrator over stub providers and real gates.

use super::*;
use crate::commands::play_native_resolve::NativeError;
use crate::error::AniError;
use crate::scraper::gate::{ScrapePriority, ScraperGate, FAILURE_THRESHOLD};
use crate::scraper::provider::{BrowseHit, EpisodeRef, Provider, ProviderId, StreamSource};
use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

/// A provider that only knows its name; the attempt decides what
/// each one does.
struct Stub(ProviderId);

#[async_trait::async_trait]
impl Provider for Stub {
    fn id(&self) -> ProviderId {
        self.0
    }
    async fn search(&self, _q: &str) -> crate::error::Result<Vec<BrowseHit>> {
        unreachable!()
    }
    async fn episodes(&self, _s: &str) -> crate::error::Result<Vec<EpisodeRef>> {
        unreachable!()
    }
    async fn has_mode(&self, _e: u64, _m: &str) -> crate::error::Result<bool> {
        unreachable!()
    }
    async fn master_playlist_url(&self, _e: u64, _m: &str) -> crate::error::Result<StreamSource> {
        unreachable!()
    }
    async fn playlist(&self, _u: &str, _r: Option<&str>) -> crate::error::Result<String> {
        unreachable!()
    }
    async fn detail_year(&self, _s: &str) -> crate::error::Result<Option<u32>> {
        unreachable!()
    }
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        None
    }
}

#[derive(Clone)]
enum Behavior {
    Answer(&'static str),
    Unreachable(fn() -> AniError),
    Miss {
        clean: bool,
    },
    /// The show found, the episode not: the provider's own verdict
    /// on the episode.
    MissEpisode,
    /// The answered dead end of a walk whose every pool was refused
    /// on how its hits are named.
    Refused,
    Stall,
}

/// The attempt: what each provider does when asked, and who was asked.
struct Scripted {
    behavior: HashMap<ProviderId, Behavior>,
    asked: Mutex<Vec<ProviderId>>,
    /// The provider a miss is attributed to — what a negative row
    /// would name — as the walk reports it.
    answered_by: Option<ProviderId>,
}

impl Scripted {
    fn new(script: &[(ProviderId, Behavior)]) -> Self {
        Self {
            behavior: script.iter().cloned().collect(),
            asked: Mutex::new(Vec::new()),
            answered_by: None,
        }
    }
    fn asked(&self) -> Vec<ProviderId> {
        self.asked.lock().expect("asked").clone()
    }
}

/// A scripted answer that carries a negative — the probe's "found,
/// without the mode" — starts with this.
const ABSENT: &str = "absent from ";

/// A scripted answer that is inconclusive — the probe's "found, and
/// no row answered for the mode" — starts with this.
const NOTHING: &str = "nothing from ";

#[async_trait::async_trait]
impl Attempt for Scripted {
    type Output = &'static str;
    fn is_negative(output: &&'static str) -> bool {
        output.starts_with(ABSENT)
    }
    fn is_inconclusive(output: &&'static str) -> bool {
        output.starts_with(NOTHING)
    }
    async fn run(&mut self, provider: &dyn Provider) -> Result<&'static str, NativeError> {
        self.asked.lock().expect("asked").push(provider.id());
        match self
            .behavior
            .get(&provider.id())
            .cloned()
            .expect("scripted")
        {
            Behavior::Answer(v) => Ok(v),
            Behavior::Unreachable(make) => Err(NativeError {
                error: make(),
                clean_miss: false,
                failed_at: None,
                refused_by_name: false,
            }),
            Behavior::Miss { clean } => Err(NativeError {
                error: AniError::NoResults,
                clean_miss: clean,
                failed_at: None,
                refused_by_name: false,
            }),
            Behavior::Refused => Err(NativeError {
                error: AniError::NoResults,
                clean_miss: false,
                failed_at: None,
                refused_by_name: true,
            }),
            Behavior::MissEpisode => Err(NativeError {
                error: AniError::EpisodeUnavailable,
                clean_miss: false,
                failed_at: None,
                refused_by_name: false,
            }),
            Behavior::Stall => std::future::pending().await,
        }
    }

    fn missed_by(&mut self, provider: ProviderId) {
        self.answered_by = Some(provider);
    }
}

struct Gates {
    a: ScraperGate,
    b: ScraperGate,
}

impl Gates {
    fn new() -> Self {
        Self {
            a: ScraperGate::new(),
            b: ScraperGate::new(),
        }
    }
    fn of(&self, p: ProviderId) -> &ScraperGate {
        match p {
            ProviderId::TestA => &self.a,
            ProviderId::TestB => &self.b,
            shipped => unreachable!("the matrix runs on the test providers, not {shipped:?}"),
        }
    }
    fn open(&self, p: ProviderId) {
        for _ in 0..FAILURE_THRESHOLD {
            self.of(p).record(
                crate::scraper::gate::ScrapeOutcome::Failure,
                tokio::time::Instant::now(),
            );
        }
    }
    /// The provider answered a rate limit with a window: an
    /// advertised pause, which the gate keeps apart from the breaker.
    fn pause(&self, p: ProviderId) {
        self.of(p).record(
            crate::scraper::gate::ScrapeOutcome::RateLimited {
                retry_after: Some(Duration::from_secs(120)),
            },
            tokio::time::Instant::now(),
        );
    }
}

const ORDER: [ProviderId; 2] = [ProviderId::TestA, ProviderId::TestB];

fn stub(p: ProviderId) -> crate::error::Result<Box<dyn Provider>> {
    Ok(Box::new(Stub(p)))
}

async fn run<'a>(
    gates: &'a Gates,
    priority: ScrapePriority,
    attempt: &mut Scripted,
) -> Result<Attempted<'a, &'static str>, NativeError> {
    with_failover(
        &ORDER,
        None,
        priority,
        Duration::from_secs(60),
        Duration::from_secs(20),
        stub,
        |p| gates.of(p),
        attempt,
    )
    .await
}

#[tokio::test]
async fn the_fallback_answers_when_the_primary_is_unreachable() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestB, Behavior::Answer("from b")),
    ]);
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("answered");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "from b");
    assert_eq!(attempt.asked(), [ProviderId::TestA, ProviderId::TestB]);
}

#[tokio::test]
async fn each_attempts_outcome_lands_on_its_own_gate() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestB, Behavior::Answer("ok")),
    ]);
    for _ in 0..FAILURE_THRESHOLD {
        run(&gates, ScrapePriority::Interactive, &mut attempt)
            .await
            .expect("answered");
    }
    assert!(
        gates.a.is_open(),
        "the primary's failures opened its breaker"
    );
    assert!(
        !gates.b.is_open(),
        "the fallback's successes were recorded on the fallback's gate, not the primary's"
    );
}

#[tokio::test]
async fn a_miss_does_not_fail_over() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::Answer("never asked")),
    ]);
    let err = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect_err("a miss is an answer");
    assert!(matches!(err.error, AniError::NoResults));
    assert!(
        err.clean_miss,
        "the primary answered cleanly; the verdict stands"
    );
    assert_eq!(attempt.asked(), [ProviderId::TestA]);
}

#[tokio::test]
async fn an_open_breaker_skips_the_primary_while_another_remains() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("must not be asked")),
        (ProviderId::TestB, Behavior::Answer("from b")),
    ]);
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("answered");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(attempt.asked(), [ProviderId::TestB]);
}

/// An advertised rate-limit window is the provider refusing, as an
/// open breaker is: a walk asked during it is told to come back
/// later, so it moves on while another provider remains — on a
/// background walk too, where waiting inside the gate for the window
/// would spend the attempt budget before the fallback is asked.
#[tokio::test]
async fn a_provider_in_a_rate_limit_pause_is_skipped_while_another_remains() {
    for priority in [ScrapePriority::Interactive, ScrapePriority::Background] {
        let gates = Gates::new();
        gates.pause(ProviderId::TestA);
        let mut attempt = Scripted::new(&[
            (ProviderId::TestA, Behavior::Answer("must not be asked")),
            (ProviderId::TestB, Behavior::Answer("from b")),
        ]);
        let got = run(&gates, priority, &mut attempt).await.expect("answered");
        assert_eq!(got.provider, ProviderId::TestB, "{priority:?}");
        assert_eq!(attempt.asked(), [ProviderId::TestB], "{priority:?}");
    }
}

#[tokio::test]
async fn the_last_provider_is_tried_even_in_a_rate_limit_pause() {
    let gates = Gates::new();
    gates.pause(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestB, Behavior::Answer("from b")),
    ]);
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("the last provider is always tried");
    assert_eq!(got.provider, ProviderId::TestB);
}

#[tokio::test]
async fn the_last_provider_is_tried_even_with_an_open_breaker() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("must not be asked")),
        (ProviderId::TestB, Behavior::Answer("tried anyway")),
    ]);
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("answered");
    assert_eq!(got.value, "tried anyway");
    assert_eq!(attempt.asked(), [ProviderId::TestB]);
}

#[tokio::test(start_paused = true)]
async fn a_stalled_primary_yields_to_the_fallback_within_its_budget() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Stall),
        (ProviderId::TestB, Behavior::Answer("from b")),
    ]);
    let started = tokio::time::Instant::now();
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("answered");
    assert_eq!(got.provider, ProviderId::TestB);
    let waited = started.elapsed();
    assert!(
        waited >= Duration::from_secs(20) && waited < Duration::from_secs(21),
        "the primary got its budget and no more: {waited:?}"
    );
}

/// A skipped provider is owed its half-open trial on an interactive
/// walk, so the walk keeps an attempt budget in reserve for it: a
/// fallback that stalls is cut off at its attempt budget, not handed
/// the whole remainder, and the recovered primary gets its turn.
#[tokio::test(start_paused = true)]
async fn a_stalled_fallback_leaves_the_skipped_primary_its_trial() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("from a")),
        (ProviderId::TestB, Behavior::Stall),
    ]);
    let started = tokio::time::Instant::now();
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("the recovered primary answered");
    assert_eq!(got.provider, ProviderId::TestA);
    let waited = started.elapsed();
    assert!(
        waited >= Duration::from_secs(20) && waited < Duration::from_secs(21),
        "the fallback got one attempt budget, then the primary its trial: {waited:?}"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "skipped first, retried after the stall"
    );
}

/// A background walk never retries a skipped provider, so nothing is
/// held back for it: the fallback keeps the whole remainder.
#[tokio::test(start_paused = true)]
async fn a_background_walk_gives_a_stalled_fallback_the_whole_remainder() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("must not be asked")),
        (ProviderId::TestB, Behavior::Stall),
    ]);
    let started = tokio::time::Instant::now();
    let err = run(&gates, ScrapePriority::Background, &mut attempt)
        .await
        .expect_err("the stall is the verdict");
    assert!(matches!(err.error, AniError::Timeout), "{:?}", err.error);
    let waited = started.elapsed();
    assert!(
        waited >= Duration::from_secs(60) && waited < Duration::from_secs(61),
        "the whole remainder went to the fallback: {waited:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB]);
}

/// The runner reports the answer as the provider gave it. A clean
/// miss on the fallback while the primary was unreachable is the
/// fallback's clean miss — whose verdict a negative row is, and
/// while whom it may be served, is the cache's rule, which names the
/// provider on the row and serves it only while every provider
/// ahead of that one is down.
#[tokio::test]
async fn a_fallbacks_clean_miss_after_an_unreachable_primary_stays_its_clean_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Upstream { status: 503 }),
        ),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let err = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect_err("missed");
    assert!(matches!(err.error, AniError::NoResults));
    assert!(
        err.clean_miss,
        "the fallback searched every alias and found nothing; that is its clean miss"
    );
}

#[tokio::test]
async fn when_every_provider_is_unreachable_the_primarys_error_surfaces() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Upstream { status: 503 }),
        ),
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect_err("nobody answered");
    assert!(
        matches!(err.error, AniError::Upstream { status: 503 }),
        "the primary's outage is what the user is told about: {:?}",
        err.error
    );
    assert_eq!(attempt.asked(), [ProviderId::TestA, ProviderId::TestB]);
}

/// A provider whose host did not resolve is unreachable: the walk
/// moves on to the next one, and when nobody answers, the verdict the
/// user is told about keeps the host whose lookup failed — the one
/// failure whose advice needs the name — rather than becoming the
/// next provider's dropped connection.
#[tokio::test]
async fn a_host_that_did_not_resolve_fails_over_and_its_host_survives_the_verdict() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::DnsFailed {
                host: "a.invalid".into(),
            }),
        ),
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect_err("nobody answered");
    assert_eq!(
        attempt.asked(),
        [ProviderId::TestA, ProviderId::TestB],
        "the lookup failure moved the walk on"
    );
    assert!(
        matches!(&err.error, AniError::DnsFailed { host } if host == "a.invalid"),
        "{:?}",
        err.error
    );
    assert!(!err.clean_miss, "an unreachable provider proves no absence");
}

/// The fallback still answers past a primary whose host did not
/// resolve, and its answer is the walk's.
#[tokio::test]
async fn the_fallback_answers_past_a_primary_whose_host_did_not_resolve() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::DnsFailed {
                host: "a.invalid".into(),
            }),
        ),
        (ProviderId::TestB, Behavior::Answer("from b")),
    ]);
    let got = run(&gates, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect("answered");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "from b");
}

#[test]
fn what_fails_over_is_the_provider_being_unreachable_refusing_or_broken() {
    for e in [
        AniError::Network,
        AniError::Timeout,
        AniError::GateRefused,
        AniError::RateLimited {
            retry_after_secs: None,
            refused_by: None,
        },
        AniError::Upstream { status: 503 },
        AniError::Upstream { status: 403 },
    ] {
        assert!(fails_over(&e), "{e:?}");
    }
    assert!(
        fails_over(&AniError::ParseFailed { detail: "x".into() }),
        "a parse failure is the site having changed shape — broken, not answering"
    );
    assert!(
        fails_over(&AniError::StreamServerFailed {
            stage: "embed",
            host: None,
        }),
        "a stream server that did not serve stands for the transport and parse failures that failed over under their own names"
    );
    assert!(
        fails_over(&AniError::DnsFailed {
            host: "hianime.invalid".into(),
        }),
        "a host that did not resolve is the provider being unreachable"
    );
    assert!(!fails_over(&AniError::NoResults));
    assert!(
        !fails_over(&AniError::EpisodeUnavailable),
        "an episode the provider does not carry is an answer too"
    );
    assert!(
        !fails_over(&AniError::Upstream { status: 404 }),
        "an answered not-found is an answer"
    );
}

// ── the state's providers ───────────────────────────────────────────

use crate::app::AppState;
use crate::commands::play_native_resolve::NativeResolveRequest;

/// A state ordering `order`, every provider in it unreachable: every
/// attempt is the transport failing to connect, the shape that fails
/// over.
fn unroutable_state(td: &tempfile::TempDir, order: &[ProviderId]) -> AppState {
    let mut state = shipped_state(td);
    state.providers.set_order(order.to_vec());
    // Every test provider answers — unreachably — whether or not it is
    // ordered: one the walk asks by mistake records its failure on its
    // own gate, where a test can see it.
    for p in ProviderId::TEST {
        state.providers.set_stub(std::sync::Arc::new(
            crate::scraper::table_provider::TableProvider::unreachable().answering_as(*p),
        ));
    }
    state
}

/// A state walking the shipped providers, each pointed at an
/// unroutable origin.
fn shipped_state(td: &tempfile::TempDir) -> AppState {
    use crate::meta::kitsu::KitsuClient;
    use crate::proxy::{AppSecret, ProxyOrigin, SessionTable};
    AppState {
        secret: AppSecret::random(),
        sessions: SessionTable::new(),
        proxy_http: reqwest::Client::new(),
        host_budget: crate::proxy::host_budget::HostBudget::fresh(),
        meta_http: reqwest::Client::new(),
        proxy_origin: ProxyOrigin::new("127.0.0.1", 12_345),
        bundled_bin: None,
        legacy_sweep: crate::legacy_script::SweepReport::default(),
        history_path: td.path().join("history"),
        providers: ProviderId::ALL
            .iter()
            .fold(crate::provider_set::ProviderSet::shipped(), |set, p| {
                set.with_origin(*p, "http://127.0.0.1:1")
            }),
        image_cache_dir: td.path().join("images"),
        cache_pool: crate::cache::open_in_memory().expect("in-mem pool"),
        kitsu: KitsuClient::with_base(reqwest::Client::new(), "http://127.0.0.1:1"),
        config_path: td.path().join("config.toml"),
        state_dir: td.path().join("state"),
        internal_secret: crate::account::InternalSecret::random(),
        mal_refresh: crate::meta::mal_user::MalRefreshState::new(),
        account_write_locks: crate::commands::account::AccountWriteLocks::new(),
        availability_refreshes: crate::commands::availability_refresh::AvailabilityRefreshes::new(),
        flags: crate::flags::FlagStore::fixed(crate::flags::DECLARED),
    }
}

/// One failure short of the breaker opening, so the next recorded
/// failure — and only a recorded failure — opens it.
fn one_short_of_open(gate: &ScraperGate) {
    for _ in 0..FAILURE_THRESHOLD - 1 {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
}

async fn resolve_unreachable(state: &AppState) -> NativeError {
    let mut attempt = ResolveAttempt {
        request: NativeResolveRequest {
            title: "Unreachable Show",
            alt_titles: &[],
            episode: "1",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: None,
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        on_progress: &mut |_| {},
        answered_by: None,
    };
    super::run(state, ScrapePriority::Interactive, &mut attempt)
        .await
        .expect_err("nobody answers")
}

#[test]
fn each_shipped_provider_gets_a_client_of_its_own_on_its_own_gate() {
    let td = tempfile::tempdir().expect("td");
    let state = shipped_state(&td);
    // The direct route's client is built for the show a route placed
    // on it.
    let show = crate::scraper::direct::DirectShow {
        kitsu_id: "1".into(),
        title: "Cowboy Bebop".into(),
        listing: Vec::new(),
    };
    for p in ProviderId::ALL.iter().copied() {
        let client = client_for(&state, p, ScrapePriority::Interactive, Some(&show), None)
            .expect("a curl on PATH");
        assert_eq!(client.id(), p);
    }
}

#[test]
fn the_direct_route_with_no_show_placed_on_it_has_no_client() {
    let td = tempfile::tempdir().expect("td");
    let state = shipped_state(&td);
    assert!(matches!(
        client_for(
            &state,
            ProviderId::Megaplay,
            ScrapePriority::Interactive,
            None,
            None
        ),
        Err(AniError::Network)
    ));
}

/// A walk over the real arm of `client_for`: the shipped client, over
/// the real transport, against a local origin. Background traffic
/// through an open breaker is refused before any request leaves; with
/// the breaker closed, the same walk reaches the origin — so the
/// silence is the gate's doing, not an origin nobody could reach.
#[tokio::test]
async fn a_shipped_clients_requests_are_admitted_through_its_providers_gate() {
    use wiremock::matchers::method;
    let origin = wiremock::MockServer::start().await;
    wiremock::Mock::given(method("GET"))
        .respond_with(wiremock::ResponseTemplate::new(404))
        .mount(&origin)
        .await;
    let td = tempfile::tempdir().expect("td");
    let mut state = shipped_state(&td);
    state.providers.set_order(vec![ProviderId::Hianime]);
    state
        .providers
        .set_origin(ProviderId::Hianime, origin.uri());

    let walk = |state: &AppState| {
        let state = state.clone();
        async move {
            let mut attempt = ResolveAttempt {
                request: NativeResolveRequest {
                    title: "Gated Show",
                    alt_titles: &[],
                    episode: "1",
                    mode: "sub",
                    quality: "best",
                    wanted: crate::scraper::track_preference::Wanted::locale("en"),
                    expected_count: None,
                    year: None,
                    subtype: None,
                    version: None,
                    stamps_beside: None,
                    tail: None,
                    heard: None,
                },
                on_progress: &mut |_| {},
                answered_by: None,
            };
            super::run(&state, ScrapePriority::Background, &mut attempt)
                .await
                .map(|_| ())
        }
    };

    for _ in 0..FAILURE_THRESHOLD {
        state.providers.gate(ProviderId::Hianime).record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    let refused = walk(&state).await.expect_err("an open breaker refuses");
    assert!(
        matches!(refused.error, AniError::GateRefused),
        "{:?}",
        refused.error
    );
    assert!(
        origin
            .received_requests()
            .await
            .expect("recorded")
            .is_empty(),
        "nothing left for the origin while the breaker was open"
    );

    state.providers.gate(ProviderId::Hianime).record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    let _ = walk(&state).await;
    assert!(
        !origin
            .received_requests()
            .await
            .expect("recorded")
            .is_empty(),
        "with the breaker closed the same walk reaches the origin"
    );
}

#[test]
fn a_test_only_provider_answers_only_from_a_registered_table() {
    let td = tempfile::tempdir().expect("td");
    let state = shipped_state(&td);
    for p in ProviderId::TEST.iter().copied() {
        assert!(
            matches!(
                client_for(&state, p, ScrapePriority::Interactive, None, None),
                Err(AniError::Network)
            ),
            "{p:?} is nobody's site"
        );
    }
}

#[tokio::test]
async fn a_walk_runs_against_the_states_providers_and_each_hears_its_own_outcome() {
    let td = tempfile::tempdir().expect("td");
    let state = unroutable_state(&td, &ORDER);
    one_short_of_open(state.providers.gate(ProviderId::TestA));
    one_short_of_open(state.providers.gate(ProviderId::TestB));
    let err = resolve_unreachable(&state).await;
    assert!(fails_over(&err.error), "{:?}", err.error);
    assert!(
        state.providers.gate(ProviderId::TestA).is_open(),
        "the primary's failure landed on its own breaker"
    );
    assert!(
        state.providers.gate(ProviderId::TestB).is_open(),
        "the fallback's failure landed on its own breaker"
    );
}

#[tokio::test]
async fn only_the_providers_the_state_orders_are_asked() {
    let td = tempfile::tempdir().expect("td");
    let state = unroutable_state(&td, &[ProviderId::TestA]);
    one_short_of_open(state.providers.gate(ProviderId::TestA));
    one_short_of_open(state.providers.gate(ProviderId::TestB));
    let err = resolve_unreachable(&state).await;
    assert!(fails_over(&err.error), "{:?}", err.error);
    assert!(state.providers.gate(ProviderId::TestA).is_open());
    assert!(
        !state.providers.gate(ProviderId::TestB).is_open(),
        "a provider outside the order is never asked"
    );
    assert!(
        state
            .providers
            .stub(ProviderId::TestB)
            .expect("registered")
            .asked()
            .is_empty(),
        "and its log says so"
    );
}

// ── a remembered provider ───────────────────────────────────────────

/// An attempt that records who it was asked of and answers nobody.
struct Recording {
    asked: Vec<ProviderId>,
}

#[async_trait::async_trait]
impl Attempt for Recording {
    type Output = ();
    async fn run(&mut self, provider: &dyn Provider) -> Result<(), NativeError> {
        self.asked.push(provider.id());
        Err(NativeError {
            error: AniError::Network,
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        })
    }

    fn missed_by(&mut self, _provider: ProviderId) {}
}

#[test]
fn a_remembered_provider_leads_the_order_and_a_foreign_one_changes_nothing() {
    assert_eq!(
        order_with_affinity(&ORDER, Some(ProviderId::TestB)),
        vec![ProviderId::TestB, ProviderId::TestA]
    );
    assert_eq!(order_with_affinity(&ORDER, Some(ProviderId::TestA)), ORDER);
    assert_eq!(order_with_affinity(&ORDER, None), ORDER);
    assert_eq!(
        order_with_affinity(&[ProviderId::TestA], Some(ProviderId::TestB)),
        vec![ProviderId::TestA],
        "a provider the state does not list is not asked on a row's say-so"
    );
}

#[tokio::test]
async fn a_walk_starts_from_the_remembered_provider() {
    let td = tempfile::tempdir().expect("td");
    let state = unroutable_state(&td, &ORDER);
    let mut attempt = Recording { asked: Vec::new() };
    let route = crate::direct_route::Route::without_direct(&state);
    let _ = run_from(
        &state,
        &route,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    assert_eq!(attempt.asked, vec![ProviderId::TestB, ProviderId::TestA]);
}

mod failover_props {
    use super::fails_over;
    use crate::error::AniError;
    use proptest::prelude::*;

    /// An error a walk can meet, paired with whether it is the provider
    /// being unreachable, refusing or broken: transport failures, a
    /// timeout, a gate refusal, a rate limit with any hint, a page the
    /// parser no longer reads, a stream server that did not serve, and
    /// an upstream block — 403, 429 or a server error — move the walk
    /// on; an answer, whatever its kind, does not. The expectation is stated by that rule, not by the
    /// predicate under test.
    fn error_and_whether_it_fails_over() -> impl Strategy<Value = (AniError, bool)> {
        prop_oneof![
            any::<()>().prop_map(|()| (AniError::Network, true)),
            any::<()>().prop_map(|()| (AniError::Timeout, true)),
            "[a-z.]{1,16}".prop_map(|host| (AniError::DnsFailed { host }, true)),
            any::<()>().prop_map(|()| (AniError::GateRefused, true)),
            prop::option::of(0u64..100_000).prop_map(|retry_after_secs| (
                AniError::RateLimited {
                    retry_after_secs,
                    refused_by: None
                },
                true
            )),
            "[a-z ]{0,24}".prop_map(|detail| (AniError::ParseFailed { detail }, true)),
            prop::option::of("[a-z.]{1,16}").prop_map(|host| {
                (
                    AniError::StreamServerFailed {
                        stage: "embed",
                        host,
                    },
                    true,
                )
            }),
            (100u16..600).prop_map(|status| {
                let block = status == 403 || status == 429 || status >= 500;
                (AniError::Upstream { status }, block)
            }),
            any::<()>().prop_map(|()| (AniError::NoResults, false)),
            any::<()>().prop_map(|()| (AniError::Cache, false)),
            any::<()>().prop_map(|()| (AniError::Io, false)),
            any::<()>().prop_map(|()| (AniError::Config, false)),
            any::<()>().prop_map(|()| (AniError::Metadata, false)),
            any::<()>().prop_map(|()| (AniError::FfmpegMissing, false)),
        ]
    }

    proptest! {
        /// The walk moves on exactly for the unreachable, refusing and
        /// broken kinds, and never for an answer.
        #[test]
        fn the_walk_moves_on_exactly_for_the_unreachable_refusing_and_broken(
            (error, expected) in error_and_whether_it_fails_over(),
        ) {
            prop_assert_eq!(fails_over(&error), expected, "{:?}", error);
        }
    }
}

mod budget_props {
    use super::walk_budget;
    use proptest::prelude::*;
    use std::time::Duration;

    proptest! {
        /// Whatever the attempt gets, the providers still owed a trial
        /// keep one attempt budget each of what remains; the last
        /// attempt with nobody owed keeps the whole remainder; nothing
        /// is handed out once the total, or what is left after the
        /// reserve, is spent.
        #[test]
        fn the_owed_trials_keep_their_budget(
            total_secs in 1u64..120,
            attempt_secs in 1u64..60,
            elapsed_secs in 0u64..150,
            last in prop::bool::ANY,
            owed in 0usize..4,
        ) {
            let total = Duration::from_secs(total_secs);
            let attempt = Duration::from_secs(attempt_secs);
            let elapsed = Duration::from_secs(elapsed_secs);
            // A paused clock holds still between the two readings, so
            // what the budget sees elapsed is exactly what was set.
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_time()
                .start_paused(true)
                .build()
                .expect("runtime");
            let _clock = rt.enter();
            let overall = tokio::time::Instant::now() - elapsed;
            let remaining = total.saturating_sub(elapsed);
            let reserve = attempt * u32::try_from(owed).expect("small");
            let got = walk_budget(overall, total, attempt, last, owed);
            if remaining.is_zero() {
                prop_assert_eq!(got, None);
            } else if last && owed == 0 {
                prop_assert_eq!(got, Some(remaining));
            } else if remaining <= reserve {
                prop_assert_eq!(got, None);
            } else {
                let budget = got.expect("an attempt");
                prop_assert!(budget <= attempt);
                prop_assert!(budget + reserve <= remaining);
            }
        }
    }
}

mod trial_props {
    use super::trials_owed;
    use crate::scraper::gate::ScrapePriority;
    use proptest::prelude::*;

    proptest! {
        /// An interactive walk owes every skipped provider a trial —
        /// the gate would admit the click through the open breaker —
        /// and a background walk owes none, whatever was skipped.
        #[test]
        fn a_trial_is_owed_per_skipped_provider_on_an_interactive_walk_only(
            interactive in prop::bool::ANY,
            skipped in 0usize..6,
        ) {
            let priority = if interactive {
                ScrapePriority::Interactive
            } else {
                ScrapePriority::Background
            };
            let owed = trials_owed(priority, skipped);
            prop_assert_eq!(owed, if interactive { skipped } else { 0 });
        }
    }
}

mod affinity_props {
    use super::order_with_affinity;
    use crate::scraper::provider::ProviderId;
    use proptest::prelude::*;

    fn provider() -> impl Strategy<Value = ProviderId> {
        prop_oneof![Just(ProviderId::TestA), Just(ProviderId::TestB)]
    }

    /// Any listing of the known providers, each at most once.
    fn order() -> impl Strategy<Value = Vec<ProviderId>> {
        prop::collection::vec(provider(), 0..3).prop_map(|mut v| {
            let mut seen = Vec::new();
            v.retain(|p| {
                let new = !seen.contains(p);
                seen.push(*p);
                new
            });
            v
        })
    }

    proptest! {
        /// The result is the order itself, reordered at most by
        /// moving the remembered provider to the front.
        #[test]
        fn the_order_is_kept_except_for_the_remembered_provider(
            order in order(),
            hint in prop::option::of(provider()),
        ) {
            let got = order_with_affinity(&order, hint);
            let mut sorted_got = got.clone();
            let mut sorted_order = order.clone();
            sorted_got.sort_by_key(|p| p.label());
            sorted_order.sort_by_key(|p| p.label());
            prop_assert_eq!(sorted_got, sorted_order);
            match hint {
                Some(h) if order.contains(&h) => prop_assert_eq!(got.first(), Some(&h)),
                _ => prop_assert_eq!(&got, &order),
            }
            let rest_got: Vec<_> = got.iter().filter(|p| Some(**p) != hint).collect();
            let rest_order: Vec<_> = order.iter().filter(|p| Some(**p) != hint).collect();
            prop_assert_eq!(rest_got, rest_order);
        }
    }
}

mod surfaced_miss_props {
    use super::{miss_past_affinity, unavailability};
    use crate::commands::play_native_resolve::NativeError;
    use crate::error::AniError;
    use proptest::prelude::*;

    /// An error a miss can carry, or one a walk surfaces when nothing
    /// answered.
    fn error() -> impl Strategy<Value = AniError> {
        prop_oneof![
            any::<()>().prop_map(|()| AniError::NoResults),
            any::<()>().prop_map(|()| AniError::Network),
            any::<()>().prop_map(|()| AniError::Timeout),
            (100u16..600).prop_map(|status| AniError::Upstream { status }),
            "[a-z ]{0,12}".prop_map(|detail| AniError::ParseFailed { detail }),
        ]
    }

    proptest! {
        /// A miss is displaced by the remembered provider's
        /// unavailability exactly when it is clean and that provider
        /// was not heard from: a clean miss says nothing about the
        /// show the row's provider listed, and neither would the
        /// title's absence from the catalogue; any other miss is the
        /// walk's verdict as given.
        #[test]
        fn only_a_clean_miss_past_an_undenied_affinity_is_displaced(
            remembered_undenied in any::<bool>(),
            clean_miss in any::<bool>(),
            error in error(),
        ) {
            let miss = NativeError { error, clean_miss, failed_at: None, refused_by_name: false };
            prop_assert_eq!(
                miss_past_affinity(remembered_undenied, &miss),
                clean_miss && remembered_undenied
            );
        }

        /// What displaces it is the error that took the remembered
        /// provider out of the walk, untouched — error, flag and
        /// instant — or, when none was saved because the provider was
        /// skipped and never asked, the gate's refusal, never clean.
        #[test]
        fn the_unavailability_is_the_saved_error_or_the_gates_refusal(
            saved in prop::option::of((error(), any::<bool>(), prop::option::of(0u64..10_000))),
        ) {
            match saved {
                Some((error, clean_miss, failed_at_offset_ms)) => {
                    let failed_at = failed_at_offset_ms.map(|ms| {
                        tokio::time::Instant::now() + std::time::Duration::from_millis(ms)
                    });
                    let before = format!("{error:?}");
                    let got = unavailability(Some(NativeError { error, clean_miss, failed_at, refused_by_name: false }));
                    prop_assert_eq!(format!("{:?}", got.error), before);
                    prop_assert_eq!(got.clean_miss, clean_miss);
                    prop_assert_eq!(got.failed_at, failed_at);
                }
                None => {
                    let got = unavailability(None);
                    prop_assert!(matches!(got.error, AniError::GateRefused), "{:?}", got.error);
                    prop_assert!(!got.clean_miss);
                    prop_assert_eq!(got.failed_at, None);
                }
            }
        }
    }
}

mod negative_rank_props {
    use super::{firmer_negative, negative_outranks, Attempted, Negative, Stub};
    use crate::commands::play_native_resolve::NativeError;
    use crate::error::AniError;
    use crate::scraper::provider::ProviderId;
    use proptest::prelude::*;

    /// The shape of a negative a walk can hold, in values that build
    /// it as many times as a property needs: neither the errors nor
    /// the answers are cloneable. Kind 5 is a negative answer, kind 6
    /// the unknown verdict an inconclusive answer leaves, kind 7 the
    /// episode verdict — the show found, this episode not carried —
    /// which is never a clean miss; the rest are title misses and the
    /// errors that stand in for one.
    #[derive(Debug, Clone)]
    struct Shape {
        kind: u8,
        status: u16,
        detail: String,
        clean_miss: bool,
        by: Option<ProviderId>,
    }

    impl Shape {
        /// A negative answer is kind 5, the unknown verdict kind 6;
        /// the rest are misses.
        fn is_answer(&self) -> bool {
            self.kind == 5
        }
        fn is_unknown(&self) -> bool {
            self.kind == 6
        }
        fn is_episode_verdict(&self) -> bool {
            self.kind == 7
        }
        /// An answered miss, an answered status, or an unreachable
        /// provider's error standing in for a miss.
        fn error(&self) -> AniError {
            match self.kind {
                0 => AniError::NoResults,
                1 => AniError::Network,
                2 => AniError::Timeout,
                3 => AniError::Upstream {
                    status: self.status,
                },
                7 => AniError::EpisodeUnavailable,
                _ => AniError::ParseFailed {
                    detail: self.detail.clone(),
                },
            }
        }
        fn negative(&self) -> Negative<'static, &'static str> {
            if self.is_unknown() {
                return Negative::Unknown(self.by);
            }
            if self.is_answer() {
                let provider = self.by.unwrap_or(ProviderId::TestA);
                return Negative::Answer(Attempted {
                    provider,
                    value: "absent",
                    client: Box::new(Stub(provider)),
                    past_undenied_affinity: false,
                });
            }
            Negative::Miss(
                NativeError {
                    error: self.error(),
                    clean_miss: self.clean_miss && !self.is_episode_verdict(),
                    failed_at: None,
                    refused_by_name: false,
                },
                self.by,
            )
        }
        /// Whether the negative found the show: an answer, the
        /// unknown verdict, the episode verdict, or a non-blocking
        /// upstream status — the chain answered it on a show the walk
        /// was inside, and it says nothing about the show's absence.
        /// A title miss did not, clean or not — an answered dead end
        /// names candidates that were not the show — and an
        /// unreachable provider's error standing in for a miss says
        /// nothing, a blocking status included.
        fn found_the_show(&self) -> bool {
            self.is_answer()
                || self.is_unknown()
                || self.is_episode_verdict()
                || (self.kind == 3 && !self.error().is_provider_block())
        }
        /// A title miss, whichever clean flag it carries.
        fn is_title_miss(&self) -> bool {
            self.kind == 0
        }
        /// The title miss that persists: a clean one.
        fn is_clean_miss(&self) -> bool {
            self.is_title_miss() && self.clean_miss
        }
        /// What tells two shapes apart once built: the kind, the
        /// clean flag of a miss, and the author.
        fn summary(&self) -> (u8, bool, Option<ProviderId>) {
            if self.is_unknown() {
                (6, false, self.by)
            } else if self.is_answer() {
                (5, false, Some(self.by.unwrap_or(ProviderId::TestA)))
            } else {
                (
                    self.kind,
                    self.clean_miss && !self.is_episode_verdict(),
                    self.by,
                )
            }
        }
    }

    fn summary_of(negative: &Negative<'_, &'static str>) -> (u8, bool, Option<ProviderId>) {
        match negative {
            Negative::Unknown(by) => (6, false, *by),
            Negative::Answer(a) => (5, false, Some(a.provider)),
            Negative::Miss(ne, by) => {
                let kind = match ne.error {
                    AniError::NoResults => 0,
                    AniError::Network => 1,
                    AniError::Timeout => 2,
                    AniError::Upstream { .. } => 3,
                    AniError::EpisodeUnavailable => 7,
                    _ => 4,
                };
                (kind, ne.clean_miss, *by)
            }
        }
    }

    fn shape() -> impl Strategy<Value = Shape> {
        (
            0u8..8,
            100u16..600,
            "[a-z ]{0,12}",
            any::<bool>(),
            prop::option::of(prop_oneof![
                Just(ProviderId::TestA),
                Just(ProviderId::TestB)
            ]),
        )
            .prop_map(|(kind, status, detail, clean_miss, by)| Shape {
                kind,
                status,
                detail,
                clean_miss,
                by,
            })
    }

    /// A configured order the walk ranks equals by: both providers in
    /// either order, one of them, or nobody.
    fn configured() -> impl Strategy<Value = Vec<ProviderId>> {
        prop_oneof![
            Just(vec![ProviderId::TestA, ProviderId::TestB]),
            Just(vec![ProviderId::TestB, ProviderId::TestA]),
            Just(vec![ProviderId::TestA]),
            Just(vec![ProviderId::TestB]),
            Just(Vec::new()),
        ]
    }

    proptest! {
        /// The earlier negative outranks the later one exactly when
        /// it is the unknown verdict and the later is not — an
        /// inconclusive provider found the show and said nothing
        /// about the mode, which no negative from elsewhere unsays —
        /// or the earlier found the show without being an absence —
        /// the episode verdict — and the later is a title miss, clean
        /// or not: an answered dead end on stale candidates is not the
        /// show found, and may not displace a verdict from a provider
        /// that found it. A negative answer found the show too, and
        /// outranks a title miss that is not clean, which persists
        /// nothing; but an absence and a clean miss both deny the show
        /// for the mode asked and both persist, so they are peers:
        /// neither outranks the other, and the configured order
        /// decides.
        #[test]
        fn an_unknown_verdict_or_a_dead_end_outranks_and_an_absence_and_a_clean_miss_are_peers(
            earlier in shape(),
            later in shape(),
        ) {
            let expected = (earlier.is_unknown() && !later.is_unknown())
                || (earlier.found_the_show()
                    && later.is_title_miss()
                    && !(earlier.is_answer() && later.is_clean_miss()));
            prop_assert_eq!(
                negative_outranks(&earlier.negative(), &later.negative()),
                expected
            );
        }

        /// The negative that stands is one of the two, untouched: the
        /// earlier when it outranks the later, the later when it
        /// outranks the earlier, and between negatives of equal rank
        /// the one whose provider stands earliest in the configured
        /// order — a negative row is served only while every provider
        /// ahead of its own is refusing — with a negative nobody gave
        /// behind every provider, and the later when neither stands
        /// ahead of the other.
        #[test]
        fn the_kept_negative_is_the_firmer_or_the_earliest_configured(
            earlier in shape(),
            later in shape(),
            configured in configured(),
        ) {
            let position = |by: Option<ProviderId>| {
                by.and_then(|p| configured.iter().position(|c| *c == p))
                    .unwrap_or(usize::MAX)
            };
            let keep_earlier = if negative_outranks(&earlier.negative(), &later.negative()) {
                true
            } else if negative_outranks(&later.negative(), &earlier.negative()) {
                false
            } else {
                position(earlier.summary().2) < position(later.summary().2)
            };
            let want = if keep_earlier { earlier.summary() } else { later.summary() };
            let got = firmer_negative(earlier.negative(), later.negative(), &configured);
            prop_assert_eq!(summary_of(&got), want);


        }
    }
}

mod episode_verdict_rank_props {
    use super::{firmer_negative, negative_outranks, Negative};
    use crate::commands::play_native_resolve::NativeError;
    use crate::error::AniError;
    use crate::scraper::provider::ProviderId;
    use proptest::prelude::*;

    /// A miss as a provider reports it: a title miss with either
    /// clean-miss flag, or the episode verdict, which is never clean,
    /// in values that build the negative as many times as a property
    /// needs.
    #[derive(Debug, Clone)]
    struct MissShape {
        episode: bool,
        clean_miss: bool,
    }

    impl MissShape {
        fn negative(&self) -> Negative<'static, &'static str> {
            Negative::Miss(
                NativeError {
                    error: if self.episode {
                        AniError::EpisodeUnavailable
                    } else {
                        AniError::NoResults
                    },
                    clean_miss: self.clean_miss,
                    failed_at: None,
                    refused_by_name: false,
                },
                Some(ProviderId::TestB),
            )
        }
    }

    fn miss() -> impl Strategy<Value = MissShape> {
        (any::<bool>(), any::<bool>()).prop_map(|(episode, clean_miss)| MissShape {
            episode,
            clean_miss: clean_miss && !episode,
        })
    }

    fn is_episode(negative: &Negative<'_, &'static str>) -> bool {
        matches!(negative, Negative::Miss(ne, _) if matches!(ne.error, AniError::EpisodeUnavailable))
    }

    proptest! {
        /// An episode verdict is a miss that found the show, so it
        /// outranks a later title miss — clean, or the answered dead
        /// end on stale candidates that is not clean — and is the one
        /// kept; a later miss of equal rank from the same provider is
        /// the one kept, neither standing ahead of the other in the
        /// configured order.
        #[test]
        fn an_episode_verdict_outranks_a_later_title_miss(earlier in miss(), later in miss()) {
            let outranks = negative_outranks(&earlier.negative(), &later.negative());
            let expected = earlier.episode && !later.episode;
            prop_assert_eq!(outranks, expected);
            let kept = firmer_negative(
                earlier.negative(),
                later.negative(),
                &[ProviderId::TestA, ProviderId::TestB],
            );
            let kept_is_earlier = if outranks { earlier.episode } else { later.episode };
            prop_assert_eq!(is_episode(&kept), kept_is_earlier);
        }
    }
}

// ── affinity yields; skipped providers are retried ──────────────────

async fn run_with<'a>(
    gates: &'a Gates,
    order: &[ProviderId],
    remembered: Option<ProviderId>,
    priority: ScrapePriority,
    attempt: &mut Scripted,
) -> Result<Attempted<'a, &'static str>, NativeError> {
    with_failover(
        order,
        remembered,
        priority,
        Duration::from_secs(60),
        Duration::from_secs(20),
        stub,
        |p| gates.of(p),
        attempt,
    )
    .await
}

/// A positive availability row proves the show and its mode at the
/// show's level, not that every episode has an embed; a remembered
/// provider's answered dead end therefore yields to the rest of the
/// order instead of ending the walk on an episode another provider
/// may serve.
#[tokio::test]
async fn a_remembered_providers_answered_miss_yields_to_the_rest() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: false }),
        (ProviderId::TestA, Behavior::Answer("a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest of the order answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "a");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

#[tokio::test]
async fn a_remembered_providers_miss_stands_when_the_rest_are_unreachable() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(
        err.clean_miss,
        "the remembered provider's clean miss stands as its own"
    );
}

/// A positive row put the remembered provider first because it
/// proved the show; while that provider is unreachable, a clean miss
/// from the rest of the order proves nothing about the row, and
/// neither does "not in the catalogue" — the show is on the provider
/// the row remembers, which is down. The verdict the user sees is
/// that provider's unavailability, the error that took it out of the
/// walk, and nothing persists: a negative would outlive the
/// remembered provider's recovery and keep a playable title disabled.
#[tokio::test]
async fn a_clean_miss_reached_after_the_remembered_provider_failed_over_surfaces_its_unavailability(
) {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(
        matches!(err.error, AniError::Network),
        "the remembered provider's own unavailability: {:?}",
        err.error
    );
    assert!(!err.clean_miss, "nothing persists over the row");
    assert_eq!(attempt.answered_by, None, "the verdict is nobody's miss");
}

/// The same walk with nothing remembered: the first provider's
/// outage says nothing about a row, and the clean miss is the
/// verdict as the provider gave it.
#[tokio::test]
async fn a_clean_miss_reached_after_an_unremembered_providers_outage_stands() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &[ProviderId::TestB, ProviderId::TestA],
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(err.clean_miss, "no row is at stake; the clean miss stands");
    assert_eq!(attempt.answered_by, Some(ProviderId::TestA));
}

/// A remembered provider skipped for refusing is unreachable the
/// same way: on a background walk it is never asked, so the rest's
/// clean miss reached past it is not the verdict either — the gate's
/// refusal is, since the skip recorded no error of the provider's —
/// and nothing persists.
#[tokio::test]
async fn a_clean_miss_reached_past_a_skipped_remembered_provider_surfaces_its_refusal_on_a_background_walk(
) {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("b")),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Background,
        &mut attempt,
    )
    .await
    .expect_err("the skipped provider was not asked");
    assert!(
        matches!(err.error, AniError::GateRefused),
        "the remembered provider's gate is refusing: {:?}",
        err.error
    );
    assert!(!err.clean_miss, "the row's provider was never heard from");
    assert_eq!(attempt.asked(), vec![ProviderId::TestA]);
    assert_eq!(attempt.answered_by, None, "the verdict is nobody's miss");
}

/// On an interactive walk the skipped remembered provider gets its
/// trial; when that trial fails over too, the provider was still
/// unreachable, and the trial's own error is the verdict rather than
/// the rest's clean miss.
#[tokio::test]
async fn a_clean_miss_reached_past_a_retried_remembered_provider_that_failed_over_surfaces_its_unavailability(
) {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(
        matches!(err.error, AniError::Network),
        "the trial's own error: {:?}",
        err.error
    );
    assert!(
        !err.clean_miss,
        "the row's provider was tried and unreachable"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
    assert_eq!(attempt.answered_by, None, "the verdict is nobody's miss");
}

/// An answer has the same standing as a miss: reached from the rest
/// of the order while the remembered provider was unreachable, it
/// says nothing about the row that provider proved, and the answer
/// says so, for the caller to keep a negative in it from persisting.
#[tokio::test]
async fn an_answer_reached_after_the_remembered_provider_failed_over_says_so() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Answer("a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest of the order answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert!(
        got.past_undenied_affinity,
        "the answer came past an unreachable remembered provider"
    );
}

/// The same walk with nothing remembered: no row is at stake.
#[tokio::test]
async fn an_answer_reached_after_an_unremembered_providers_outage_is_not_past_affinity() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Answer("a")),
    ]);
    let got = run_with(
        &gates,
        &[ProviderId::TestB, ProviderId::TestA],
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest of the order answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert!(!got.past_undenied_affinity, "no row is at stake");
}

/// A remembered provider skipped for refusing on a background walk
/// is never asked, so an answer from the rest comes past it.
#[tokio::test]
async fn an_answer_reached_past_a_skipped_remembered_provider_says_so_on_a_background_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("b")),
        (ProviderId::TestA, Behavior::Answer("a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Background,
        &mut attempt,
    )
    .await
    .expect("the rest of the order answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(attempt.asked(), vec![ProviderId::TestA]);
    assert!(
        got.past_undenied_affinity,
        "the row's provider was never heard from"
    );
}

/// When the retried remembered provider answers itself, it was heard
/// from: its answer is its own, and whatever absence it carries is
/// the remembered provider's verdict on the row.
#[tokio::test]
async fn a_retried_remembered_providers_own_answer_is_not_past_affinity() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("b")),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the retried remembered provider answered");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
    assert!(
        !got.past_undenied_affinity,
        "the remembered provider answered for itself"
    );
}

/// When the retried remembered provider answers a miss of its own,
/// it was heard from: it denied the show for itself, so the verdict
/// is a clean miss that persists. Between its miss and the primary's
/// equal one the primary's stands — first in the configured order —
/// and the row names the primary, which the read rule can serve it
/// for.
#[tokio::test]
async fn a_retried_remembered_providers_own_clean_miss_denies_the_show() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("both missed");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(
        err.clean_miss,
        "the remembered provider denied the show for itself"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestA),
        "the primary's equal miss is the row's, first in the configured order"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// A remembered provider that found the show but not the episode has
/// said something the rest of the order cannot unsay: a later title
/// miss means that provider lacks the show, not that the episode
/// verdict was wrong. The episode's verdict is the one the user sees.
#[tokio::test]
async fn a_remembered_providers_episode_verdict_outranks_a_later_title_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::MissEpisode),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &[ProviderId::TestB, ProviderId::TestA],
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served the episode");
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "the rest of the order was still asked"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "the kept verdict's provider travels with it"
    );
}

/// The same when the title miss comes from a skipped provider's
/// half-open trial: the episode verdict from the provider that was
/// tried first stands over the trial's title miss.
#[tokio::test]
async fn an_episode_verdict_outranks_a_retried_providers_title_miss() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::MissEpisode),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served the episode");
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "the episode verdict's provider, not the trial's"
    );
}

/// The gate admits an interactive click through an open breaker as
/// its half-open trial; the skip is only the fast path. When every
/// provider that was tried answered a miss, the skipped ones are
/// asked before the user is told the show is nowhere.
#[tokio::test]
async fn a_skipped_provider_is_retried_when_the_rest_only_missed_on_an_interactive_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("a")),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the recovered primary answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "skipped first, asked last"
    );
}

#[tokio::test]
async fn a_skipped_provider_stays_skipped_on_a_background_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("a")),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Background,
        &mut attempt,
    )
    .await
    .expect_err("background traffic does not trial an open breaker");
    assert!(matches!(err.error, AniError::NoResults));
    assert_eq!(attempt.asked(), vec![ProviderId::TestB]);
}

/// The same half-open trial when nothing answered at all: a skipped
/// primary and an unreachable fallback leave an interactive walk with
/// a provider it never asked and a gate that would admit the click,
/// so the skipped one is tried before the request fails.
#[tokio::test]
async fn a_skipped_provider_is_retried_when_the_rest_were_unreachable_on_an_interactive_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("a")),
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the recovered primary answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "skipped first, asked last"
    );
}

/// A skipped provider asked last answers for itself: its miss is the
/// walk's verdict, as given, not the unreachable fallback's error.
#[tokio::test]
async fn a_retried_skipped_providers_miss_is_the_verdict_when_the_rest_were_unreachable() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("the primary answered a miss");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(err.clean_miss, "the miss stands as the primary gave it");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

#[tokio::test]
async fn a_skipped_provider_stays_skipped_when_the_rest_were_unreachable_on_a_background_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("a")),
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Background,
        &mut attempt,
    )
    .await
    .expect_err("background traffic does not trial an open breaker");
    assert!(matches!(err.error, AniError::Network), "{:?}", err.error);
    assert_eq!(attempt.asked(), vec![ProviderId::TestB]);
}

// ── whose miss a verdict is ──────────────────────────────────────────

/// A miss is attributed to the provider whose miss it is. A skipped
/// primary retried on its half-open trial and found still unreachable
/// does not become the author of the fallback's verdict — named as
/// the primary's, the negative row would be served the moment its
/// breaker closed, hiding a show only the primary carries.
#[tokio::test]
async fn a_saved_miss_keeps_the_provider_that_produced_it_when_the_retried_one_is_unreachable() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("the fallback's miss stands");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(err.clean_miss);
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "the miss is the fallback's, not the retried primary's"
    );
}

/// When the retried primary answers a miss of its own, that miss is
/// the verdict, and it is the primary's: two clean misses are of
/// equal rank, and the primary stands first in the configured order.
#[tokio::test]
async fn a_retried_providers_own_miss_is_attributed_to_it() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("both missed");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
    assert_eq!(attempt.answered_by, Some(ProviderId::TestA));
}

// ── a negative answer is owed the skipped providers' trial too ────

/// The probe's "found, without the requested mode" travels as an
/// answer, not a miss, and it is a negative verdict all the same:
/// the skipped primary's gate would admit the click as its half-open
/// trial, so the primary is asked before the page is told the show
/// has no dub, and a trial that finds the mode is the walk's answer.
#[tokio::test]
async fn a_skipped_provider_is_retried_when_the_fallback_answered_absence_on_an_interactive_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("a")),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the recovered primary answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "a");
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "skipped first, asked last"
    );
}

/// The trial's own negative answer is of equal rank with the
/// fallback's, and the primary stands first in the configured order,
/// so it replaces the verdict, author and all, as a trial's miss does: the
/// primary said the show has no dub, and that is a verdict the
/// primary stands behind, served while the primary answers — the
/// fallback's absence would stand only while the primary refused,
/// which it just stopped doing.
#[tokio::test]
async fn a_retried_skipped_providers_own_absence_is_the_verdict() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("absent from a")),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("an absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "absent from a");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// A trial's clean miss does not replace the fallback's absence: the
/// absence found the show, a catalogue miss did not, but both deny
/// the show for the mode asked and both persist, so they are peers
/// and the configured order decides whose row it is: the primary's,
/// which the read rule can serve once its trial has closed its
/// breaker — a row naming the fallback would be served only while
/// the primary refused, which it just stopped doing.
#[tokio::test]
async fn a_retried_skipped_providers_clean_miss_takes_the_fallbacks_absences_place() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("both denied it; the primary's clean miss is the verdict");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(
        err.clean_miss,
        "both denied the show for the mode; the miss persists"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestA),
        "the row names the primary, first in the configured order"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "the skipped primary still got its trial"
    );
}

/// A trial that fails over leaves the verdict standing: the
/// fallback's absence, attributed to the fallback.
#[tokio::test]
async fn a_fallbacks_absence_stands_when_the_retried_skipped_provider_is_still_unreachable() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the fallback's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "absent from b");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// Background traffic keeps the skip: the fallback's absence is the
/// verdict and the skipped primary is not contacted.
#[tokio::test]
async fn a_fallbacks_absence_stands_past_a_skipped_provider_on_a_background_walk() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("must not be asked")),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Background,
        &mut attempt,
    )
    .await
    .expect("the fallback's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "absent from b");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB]);
}

/// With nothing skipped there is nobody to trial: a provider's
/// absence is its answer, as before, and the rest are not asked.
#[tokio::test]
async fn an_absence_with_nothing_skipped_is_the_answer_as_before() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("absent from a")),
        (ProviderId::TestB, Behavior::Answer("must not be asked")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("an absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "absent from a");
    assert_eq!(attempt.asked(), vec![ProviderId::TestA]);
}

/// A skipped remembered provider that answers its trial with its own
/// absence was heard from: the row's own provider denied the mode,
/// so the verdict is not past affinity. Between its absence and the
/// primary's equal one the primary's stands — first in the
/// configured order — and the row names the primary.
#[tokio::test]
async fn a_retried_remembered_providers_own_absence_denies_the_mode() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("absent from b")),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the remembered provider answered for itself");
    assert_eq!(
        got.provider,
        ProviderId::TestA,
        "the primary's equal absence stands, first in the configured order"
    );
    assert_eq!(got.value, "absent from a");
    assert!(
        !got.past_undenied_affinity,
        "the row's own provider was heard from"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// When the remembered provider's trial fails over, the rest's
/// absence stands, and it still says it came past an unreachable
/// remembered provider.
#[tokio::test]
async fn a_fallbacks_absence_past_a_retried_remembered_provider_still_down_says_so() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert!(
        got.past_undenied_affinity,
        "the remembered provider was still unreachable"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// The held answer says whether it came past an undenied affinity
/// as the walk finally stands, not as it stood when the answer was
/// given: the remembered provider was skipped when the fallback
/// answered absence, so the answer said the remembered one had not
/// denied the show; its trial then answered a clean miss, which is
/// a denial. Both providers have now denied the mode, and the
/// absence surfaces as the fallback's own, persistable — not as one
/// the caller must hold back for a row its provider just disowned.
#[tokio::test]
async fn a_fallbacks_absence_past_a_retried_remembered_providers_clean_miss_is_its_own() {
    let gates = Gates::new();
    gates.open(ProviderId::TestB);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the fallback's absence and the trial's clean miss are peers; the primary's stands");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "absent from a");
    assert!(
        !got.past_undenied_affinity,
        "the remembered provider's trial denied the show, so the absence is the fallback's own"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

// ── an inconclusive answer moves the walk on ────────────────────────

/// A provider that found the show but whose sampled rows all
/// answered nothing said nothing about the mode either way: the
/// walk moves on to the next provider, as from one unreachable,
/// instead of returning an answer the caller can only surface as
/// unknown while another provider carries the show.
#[tokio::test]
async fn an_inconclusive_answer_moves_the_walk_on_to_the_next_provider() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
        (ProviderId::TestB, Behavior::Answer("b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the next provider answered");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "b");
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// When every provider is inconclusive, nobody answered: the walk
/// surfaces the unknown verdict as a miss that is not clean, so the
/// caller persists nothing.
#[tokio::test]
async fn inconclusive_answers_from_everyone_surface_as_an_unpersistable_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
        (ProviderId::TestB, Behavior::Answer("nothing from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("nobody answered");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not absence: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// A remembered provider that is inconclusive found the show and
/// said nothing about the mode; an absence from the rest of the
/// order does not outrank that, so the verdict is unknown — the
/// remembered provider may carry the mode on a row the probe did not
/// sample — and nothing persists.
#[tokio::test]
async fn an_absence_past_a_remembered_providers_inconclusive_answer_is_unknown() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("nothing from b")),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("unknown outranks the rest's absence");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not absence: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// A skipped provider whose trial is inconclusive found the show and
/// said nothing about the mode: the clean miss it was asked against
/// does not stand over that — persisted, it would hide a show the
/// retried provider carries — so the verdict is unknown.
#[tokio::test]
async fn a_retried_skipped_providers_inconclusive_answer_makes_the_verdict_unknown() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("nobody answered for the mode");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the trial found the show, so the clean miss is not the verdict: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

// ── an inconclusive answer outranks any negative ────────────────────

/// A provider that found the show and said nothing about the mode
/// may carry it on a row the probe did not sample; a clean catalogue
/// miss from the next provider does not unsay that, and persisted it
/// would hide the title the first provider carries. The verdict is
/// unknown, attributed to nobody, and nothing persists.
#[tokio::test]
async fn an_inconclusive_answer_outranks_a_later_clean_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("nobody answered for the mode");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not the clean miss: {ne:?}"
    );
    assert_eq!(attempt.answered_by, None, "an unknown verdict names nobody");
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// The same with the next provider answering absence: a show found
/// without the mode there says nothing about the mode where the
/// first provider found the show, so the absence is not the verdict
/// either.
#[tokio::test]
async fn an_inconclusive_answer_outranks_a_later_absence() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("unknown outranks the absence");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not absence: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// The order does not matter: with the fallback first and
/// inconclusive, the primary's clean miss is outranked the same way.
#[tokio::test]
async fn an_inconclusive_fallback_outranks_the_primarys_later_clean_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("nothing from b")),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let got = run_with(
        &gates,
        &[ProviderId::TestB, ProviderId::TestA],
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("nobody answered for the mode");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not the clean miss: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// A remembered provider's own clean miss is set aside so the rest
/// can be asked; when the rest is inconclusive — found the show,
/// said nothing about the mode — the clean miss does not stand over
/// that either: the verdict is unknown, and the denial persists
/// nothing.
#[tokio::test]
async fn a_remembered_providers_clean_miss_yields_to_a_later_inconclusive_answer() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (ProviderId::TestA, Behavior::Answer("nothing from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await;
    let ne = got.expect_err("nobody answered for the mode");
    assert!(
        matches!(ne.error, AniError::NoResults) && !ne.clean_miss,
        "the verdict is unknown, not the remembered provider's clean miss: {ne:?}"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

// ── an episode miss is not a catalogue miss ─────────────────────────

/// A remembered provider that answers the episode verdict — the
/// show found, this episode not carried — did not deny the show;
/// the walk goes on, and when the rest of the order answers a clean
/// catalogue miss, that miss must not become the verdict: persisted,
/// it would be a healthy primary's negative over a show the fallback
/// carries, and the whole title would be hidden for one unserved
/// episode. The remembered provider's own verdict stands, attributed
/// to it.
#[tokio::test]
async fn a_remembered_providers_episode_miss_outranks_a_later_clean_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::MissEpisode),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
    assert!(
        !err.clean_miss,
        "the remembered provider found the show; nothing persists"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "the verdict is the remembered provider's own"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// Two episode dead ends are misses of equal standing: the one kept
/// is the provider's that stands earliest in the configured order —
/// the primary's, asked last here — and nothing persists either way.
#[tokio::test]
async fn equal_episode_misses_past_a_remembered_fallback_keep_the_primarys() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: false }),
        (ProviderId::TestA, Behavior::Miss { clean: false }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(!err.clean_miss);
    assert_eq!(attempt.answered_by, Some(ProviderId::TestA));
}

/// Two clean misses are of equal standing too: the remembered
/// provider denied the show, the rest denied it, and the primary's
/// stands — first in the configured order, asked last here — clean
/// and persistable.
#[tokio::test]
async fn equal_clean_misses_past_a_remembered_fallback_keep_the_primarys() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(err.clean_miss, "both denied the show; the miss persists");
    assert_eq!(attempt.answered_by, Some(ProviderId::TestA));
}

/// The remembered provider's episode dead end stands as its own when
/// the rest of the order is unreachable.
#[tokio::test]
async fn a_remembered_providers_episode_miss_stands_when_the_rest_are_unreachable() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: false }),
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(!err.clean_miss);
    assert_eq!(attempt.answered_by, Some(ProviderId::TestB));
}

/// An answer from the rest of the order after the remembered
/// provider's episode dead end has the same standing as one reached
/// while it was unreachable: the remembered provider has not denied
/// the show, so an absence the answer carries is the caller's to
/// surface and not to persist over the row — and the answer says so.
#[tokio::test]
async fn an_absence_reached_past_a_remembered_providers_episode_miss_says_so() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: false }),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert!(
        got.past_undenied_affinity,
        "the remembered provider found the show and did not deny it"
    );
}

/// A remembered provider that answers a clean miss has denied the
/// show; an absence from the rest is then a verdict on a show nobody
/// lists, and persists as before.
#[tokio::test]
async fn an_absence_reached_past_a_remembered_providers_clean_miss_is_its_own() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Miss { clean: true }),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert!(
        !got.past_undenied_affinity,
        "the remembered provider denied the show for itself"
    );
}

/// The skipped providers' trial keeps the same rule: a retried
/// provider's clean miss does not replace the episode verdict the
/// walk already holds — the show was found — while it does replace
/// the fallback's clean miss, the primary standing first in the
/// configured order among misses of equal standing.
#[tokio::test]
async fn a_retried_providers_clean_miss_does_not_replace_an_episode_miss() {
    let gates = Gates::new();
    gates.open(ProviderId::TestA);
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::MissEpisode),
    ]);
    let err = run_with(
        &gates,
        &[ProviderId::TestA, ProviderId::TestB],
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
    assert!(
        !err.clean_miss,
        "the fallback found the show; the retried primary's catalogue miss does not persist"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "the verdict is the provider's that found the show"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "the skipped primary still got its trial"
    );
}

// ── a remembered provider's absence yields to the rest too ──────────

/// A positive row put the remembered provider first because it
/// listed the show and the mode; when that provider now answers
/// absence for the mode, the rest of the order is asked, exactly as
/// after its episode dead end — another provider may carry the mode
/// today. Ending the walk on the remembered provider's absence would
/// tell the page the title has no dub and disable playback on a show
/// the primary dubs.
#[tokio::test]
async fn a_remembered_providers_absence_yields_to_the_rest() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("absent from b")),
        (ProviderId::TestA, Behavior::Answer("a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the rest of the order answered");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "a");
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// A remembered fallback's episode chain answered a status that is
/// neither a block nor absence — the host rejecting this request —
/// which the walk now keeps: it found the show, since the walk was
/// inside it, so it outranks the primary's clean miss rather than
/// yielding to it by configured order and then, a clean miss past an
/// undenied remembered provider, being displaced by a gate refusal
/// nobody gave. The caller sees the status.
#[tokio::test]
async fn a_remembered_providers_answered_status_outranks_the_rests_clean_miss() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Upstream { status: 401 }),
        ),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("nobody served it");
    assert!(
        matches!(err.error, AniError::Upstream { status: 401 }),
        "the remembered provider's own answered status is the verdict: {:?}",
        err.error
    );
    assert!(!err.clean_miss, "the show was found; nothing persists");
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestB),
        "attributed to the provider that answered it"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "the rest of the order was still asked"
    );
}

/// Two clean misses are negatives of equal rank, and the one kept is
/// the provider's that stands earliest in the configured order. A
/// negative row is served only while every provider ahead of its own
/// is refusing, so a row naming the fallback, written while the
/// remembered primary answered a clean miss of its own, would never
/// be served — every look at the show would walk both providers
/// again. The primary's miss stands, and persists.
#[tokio::test]
async fn equal_clean_misses_keep_the_provider_earliest_in_the_configured_order() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Miss { clean: true }),
        (ProviderId::TestB, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestA),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("both missed");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(
        err.clean_miss,
        "the remembered provider denied the show for itself; the miss persists"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestA, ProviderId::TestB],
        "the remembered primary's miss is set aside and the rest asked"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestA),
        "the row names the provider the read rule can serve it for"
    );
}

/// Two absences the same way: the remembered primary's own absence
/// stands over the fallback's, so the negative row names the primary
/// and is served while the primary answers.
#[tokio::test]
async fn equal_absences_keep_the_provider_earliest_in_the_configured_order() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Answer("absent from a")),
        (ProviderId::TestB, Behavior::Answer("absent from b")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestA),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("an absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "absent from a");
    assert!(
        !got.past_undenied_affinity,
        "the remembered provider denied the mode for itself"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestA, ProviderId::TestB]);
}

/// Two absences are negatives of equal standing — both found the
/// show — so the one kept is the provider's that stands earliest in
/// the configured order: the primary's, asked last here, attributed
/// to it; the remembered provider denied the mode for itself, so the
/// primary's absence is its own verdict, not one past an undenied
/// affinity.
#[tokio::test]
async fn equal_absences_past_a_remembered_fallback_keep_the_primarys() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("absent from b")),
        (ProviderId::TestA, Behavior::Answer("absent from a")),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("an absence is an answer");
    assert_eq!(got.provider, ProviderId::TestA);
    assert_eq!(got.value, "absent from a");
    assert!(
        !got.past_undenied_affinity,
        "the remembered provider denied the mode for itself"
    );
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// The remembered provider's absence denied the mode and the
/// primary's clean miss denied the show; both persist, so neither
/// outranks the other, and the row names the primary — first in the
/// configured order, the row the read rule can serve — rather than
/// the remembered provider a healthy primary stands ahead of.
#[tokio::test]
async fn a_remembered_providers_absence_and_the_primarys_clean_miss_are_peers() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("absent from b")),
        (ProviderId::TestA, Behavior::Miss { clean: true }),
    ]);
    let err = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("both denied it; the primary's clean miss is the verdict");
    assert!(matches!(err.error, AniError::NoResults), "{:?}", err.error);
    assert!(
        err.clean_miss,
        "the remembered provider denied the mode for itself; the miss persists"
    );
    assert_eq!(
        attempt.answered_by,
        Some(ProviderId::TestA),
        "the row names the primary, first in the configured order"
    );
    assert_eq!(
        attempt.asked(),
        vec![ProviderId::TestB, ProviderId::TestA],
        "the rest of the order was still asked"
    );
}

/// The remembered provider's absence stands as its own when the rest
/// of the order is unreachable.
#[tokio::test]
async fn a_remembered_providers_absence_stands_when_the_rest_are_unreachable() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestB, Behavior::Answer("absent from b")),
        (
            ProviderId::TestA,
            Behavior::Unreachable(|| AniError::Network),
        ),
    ]);
    let got = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect("the remembered provider's absence is an answer");
    assert_eq!(got.provider, ProviderId::TestB);
    assert_eq!(got.value, "absent from b");
    assert!(!got.past_undenied_affinity);
    assert_eq!(attempt.asked(), vec![ProviderId::TestB, ProviderId::TestA]);
}

/// The remembered provider answered the episode verdict — the show
/// is there, this episode is not — and the fallback's search hit
/// only stale candidates whose episode lists were gone: an answered
/// dead end, a title miss that is not clean. That dead end found no
/// show. It may not displace the verdict from the provider that did,
/// or the user is told the title is missing when one provider has it
/// and says which episode it lacks.
#[test]
fn an_episode_verdict_outranks_a_later_answered_title_dead_end() {
    let episode = Negative::<&'static str>::Miss(
        NativeError {
            error: AniError::EpisodeUnavailable,
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        },
        Some(ProviderId::TestA),
    );
    let dead_end = Negative::<&'static str>::Miss(
        NativeError {
            error: AniError::NoResults,
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        },
        Some(ProviderId::TestB),
    );
    assert!(negative_outranks(&episode, &dead_end));
    let kept = firmer_negative(episode, dead_end, &ORDER);
    assert!(
        matches!(kept, Negative::Miss(ref ne, Some(ProviderId::TestA)) if matches!(ne.error, AniError::EpisodeUnavailable)),
        "the episode verdict stands, with its author"
    );
}

/// A client that remembers every attempt deadline the walk tells it,
/// in order: the attempt's before it runs, and what it is told once
/// the attempt is over.
struct Deadlined {
    id: ProviderId,
    told: std::sync::Arc<Mutex<Vec<Option<tokio::time::Instant>>>>,
}

#[async_trait::async_trait]
impl Provider for Deadlined {
    fn id(&self) -> ProviderId {
        self.id
    }
    async fn search(&self, _q: &str) -> crate::error::Result<Vec<BrowseHit>> {
        unreachable!()
    }
    async fn episodes(&self, _s: &str) -> crate::error::Result<Vec<EpisodeRef>> {
        unreachable!()
    }
    async fn has_mode(&self, _e: u64, _m: &str) -> crate::error::Result<bool> {
        unreachable!()
    }
    async fn master_playlist_url(&self, _e: u64, _m: &str) -> crate::error::Result<StreamSource> {
        unreachable!()
    }
    async fn playlist(&self, _u: &str, _r: Option<&str>) -> crate::error::Result<String> {
        unreachable!()
    }
    async fn detail_year(&self, _s: &str) -> crate::error::Result<Option<u32>> {
        unreachable!()
    }
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        None
    }
    fn bound_attempt(&self, deadline: Option<tokio::time::Instant>) {
        self.told.lock().expect("told").push(deadline);
    }
}

/// An attempt's budget bounds the whole of it — the search, the
/// listings, the servers — and the client's own walk of the servers
/// has to know where that bound falls to share the remainder among
/// them; the walk tells the client the attempt's deadline before the
/// attempt runs.
#[tokio::test]
async fn the_walk_tells_the_client_the_attempts_deadline() {
    let gates = Gates::new();
    let told = std::sync::Arc::new(Mutex::new(Vec::new()));
    let mut attempt = Scripted::new(&[(ProviderId::TestA, Behavior::Answer("a"))]);
    let started = tokio::time::Instant::now();
    let seen = told.clone();
    with_failover(
        &ORDER,
        None,
        ScrapePriority::Interactive,
        Duration::from_secs(60),
        Duration::from_secs(20),
        move |p| {
            Ok(Box::new(Deadlined {
                id: p,
                told: seen.clone(),
            }) as Box<dyn Provider>)
        },
        |p| gates.of(p),
        &mut attempt,
    )
    .await
    .expect("answered");
    let deadline = told
        .lock()
        .expect("told")
        .first()
        .copied()
        .flatten()
        .expect("the walk named a deadline");
    let budget = deadline.saturating_duration_since(started);
    assert!(
        budget > Duration::from_secs(19) && budget < Duration::from_secs(21),
        "the first of two providers has the attempt budget: {budget:?}"
    );
}

/// The client the walk hands back with its answer outlives the
/// attempt — a range download resolves every later episode against
/// it — and a deadline that outlived the attempt would cap every
/// bounded server at nothing once the window had passed. A client
/// outside an attempt carries no deadline: the walk clears it before
/// the answer is returned, so the last thing the client was told is
/// none.
#[tokio::test]
async fn the_walk_clears_the_deadline_before_handing_the_client_back() {
    let gates = Gates::new();
    let told = std::sync::Arc::new(Mutex::new(Vec::new()));
    let mut attempt = Scripted::new(&[(ProviderId::TestA, Behavior::Answer("a"))]);
    let seen = told.clone();
    with_failover(
        &ORDER,
        None,
        ScrapePriority::Interactive,
        Duration::from_secs(60),
        Duration::from_secs(20),
        move |p| {
            Ok(Box::new(Deadlined {
                id: p,
                told: seen.clone(),
            }) as Box<dyn Provider>)
        },
        |p| gates.of(p),
        &mut attempt,
    )
    .await
    .expect("answered");
    let told = told.lock().expect("told");
    assert!(
        told.first().copied().flatten().is_some(),
        "the attempt was told its deadline first: {told:?}"
    );
    assert_eq!(
        told.last().copied(),
        Some(None),
        "the client is handed back with no deadline: {told:?}"
    );
}

/// A refusal by name says the catalogue lists nothing named for the
/// show — which only holds when no provider might list it. Past a
/// remembered provider that has not denied the show, the refusal is
/// not the verdict: that provider proved the show, and the walk's miss
/// says nothing about it.
#[tokio::test]
async fn a_refusal_past_an_undenied_remembered_provider_is_no_refusal_by_name() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (
            ProviderId::TestB,
            Behavior::Unreachable(|| AniError::Network),
        ),
        (ProviderId::TestA, Behavior::Refused),
    ]);
    let ne = run_with(
        &gates,
        &ORDER,
        Some(ProviderId::TestB),
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("no provider answered with the show");
    assert!(
        !ne.refused_by_name,
        "{:?} clean={}",
        ne.error, ne.clean_miss
    );
}

/// Two providers' misses stand against each other where the walk sets
/// a remembered provider's miss aside and asks the rest: a refusal by
/// one beside the other's dead end on dead listings is no refusal by
/// name, since the dead listing may have been the show's — whichever
/// of the two answered which.
#[tokio::test]
async fn a_refusal_beside_another_providers_dead_end_is_no_refusal_by_name() {
    for (remembered, rest) in [
        (Behavior::Refused, Behavior::Miss { clean: false }),
        (Behavior::Miss { clean: false }, Behavior::Refused),
    ] {
        let gates = Gates::new();
        let mut attempt =
            Scripted::new(&[(ProviderId::TestB, remembered), (ProviderId::TestA, rest)]);
        let ne = run_with(
            &gates,
            &ORDER,
            Some(ProviderId::TestB),
            ScrapePriority::Interactive,
            &mut attempt,
        )
        .await
        .expect_err("both missed");
        assert_eq!(attempt.asked().len(), 2, "both were asked");
        assert!(!ne.refused_by_name, "{:?}", attempt.asked());
    }
}

/// Every provider asked refusing by name is the refusal by name.
#[tokio::test]
async fn refusals_by_every_provider_asked_are_a_refusal_by_name() {
    let gates = Gates::new();
    let mut attempt = Scripted::new(&[
        (ProviderId::TestA, Behavior::Refused),
        (ProviderId::TestB, Behavior::Refused),
    ]);
    let ne = run_with(
        &gates,
        &ORDER,
        None,
        ScrapePriority::Interactive,
        &mut attempt,
    )
    .await
    .expect_err("refused");
    assert!(ne.refused_by_name);
}

#[test]
fn hianime_checks_its_pick_by_the_routes_mal_id_and_only_then() {
    // F0-1: no id, the genre screen as before; an id, the id decides.
    let td = tempfile::tempdir().expect("td");
    let state = shipped_state(&td);
    let plain = client_for(
        &state,
        ProviderId::Hianime,
        ScrapePriority::Interactive,
        None,
        None,
    )
    .expect("a curl on PATH");
    assert!(plain.screens_by_genre());
    let checked = client_for(
        &state,
        ProviderId::Hianime,
        ScrapePriority::Interactive,
        None,
        Some(1),
    )
    .expect("a curl on PATH");
    assert!(!checked.screens_by_genre());
}
