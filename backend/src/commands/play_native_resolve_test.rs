use super::super::play_native_test_provider::{hits, scripted, Pool, MASTER, THE_SHOW};
use super::*;

/// The key a resolve through the test's provider stamps on `slug`.
fn key(slug: &str) -> String {
    crate::scraper::provider::ShowKey::new(crate::provider_set::ProviderSet::TEST_DEFAULT, slug)
        .to_string()
}
use crate::commands::progress::ProgressLine;
use crate::scraper::provider::EpisodeRef;
use crate::scraper::table_provider::{Answer, Asked, Gated, TableProvider};

// The show catalogue every happy-path test shares: slug the-show-77,
// three episodes, a sub stream on episode 2 (`scripted`).

async fn run(
    provider: &TableProvider,
    title: &str,
    alts: &[String],
    episode: &str,
    expected: Option<u32>,
) -> (
    std::result::Result<NativeResolved, NativeError>,
    Vec<ProgressLine>,
) {
    let mut events = Vec::new();
    let got = resolve_native(
        provider,
        NativeResolveRequest {
            title,
            alt_titles: alts,
            episode,
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: expected,
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |p| events.push(p),
    )
    .await;
    (got, events)
}

#[tokio::test]
async fn canonical_title_resolves_to_the_master_url() {
    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, events) = run(&provider, "the show", &[], "2", Some(3)).await;
    let resolved = got.expect("resolved");
    assert_eq!(resolved.slug, key("the-show-77"));
    assert_eq!(resolved.title, "The Show");
    assert_eq!(resolved.master_url, "https://cdn.example/x/master.m3u8");
    // Two real episodes plus the "2.5" recap occupying slot 3: the
    // cap counts display identities, and the recap rides the extras.
    assert_eq!(resolved.episode_cap, Some(2));
    // Progress trail: structured kinds with interpolation data, so
    // Paraglide owns the user-facing copy. The subprocess path
    // relayed the script's own output verbatim; the native walk
    // FABRICATES its lines, and fabricated English in a Banner is
    // the backend returning localized strings — the contract says
    // stable keys only. The test change is this red's spec: the old
    // pin asserted the Banner shape itself.
    assert!(
        matches!(events.first(), Some(ProgressLine::Searching { provider }) if provider == crate::provider_set::ProviderSet::TEST_DEFAULT.label())
    );
    assert!(events
        .iter()
        .any(|e| matches!(e, ProgressLine::Matched { title } if title == "The Show")));
    assert!(events
        .iter()
        .any(|e| matches!(e, ProgressLine::LinksFetched { provider } if provider == crate::provider_set::ProviderSet::TEST_DEFAULT.label())));
}

// The three alias-walk tests below search an entry with a count and no
// year, and the alias that carries the show is the show's own title:
// such an entry takes a hit named for it, and these are about the walk
// reaching that alias, not about what vouches for the hit there.

#[tokio::test]
async fn alt_title_recovers_when_canonical_finds_nothing() {
    let provider = scripted(&[("the show", THE_SHOW)]);
    let alts = vec!["the show".to_string()];
    let (got, _) = run(&provider, "english name", &alts, "2", Some(3)).await;
    assert_eq!(got.expect("resolved").slug, key("the-show-77"));
}

#[tokio::test]
async fn a_rejected_pool_keeps_the_walk_going() {
    // Canonical returns only a far-off-count sibling; the alt carries
    // the real show. The picker's rejection must not end the walk.
    let provider = scripted(&[
        ("english", Pool::Hits(&[("wrong-99", "Wrong")])),
        ("the show", THE_SHOW),
    ]);
    let alts = vec!["the show".to_string()];
    let (got, _) = run(&provider, "english", &alts, "2", Some(3)).await;
    assert_eq!(got.expect("resolved").slug, key("the-show-77"));
}

#[tokio::test]
async fn a_transient_pick_failure_keeps_the_walk_going() {
    // Canonical returns a candidate whose every probe dies (no
    // episodes route → the pick's all-probes-failed Network verdict);
    // the alt carries the real show. Transport weather on one pool
    // must not end the walk — and the final verdict stays transient
    // if nothing recovers.
    let provider = scripted(&[
        ("english", Pool::Hits(&[("broken-55", "Broken")])),
        ("the show", THE_SHOW),
    ]);
    let alts = vec!["the show".to_string()];
    let (got, _) = run(&provider, "english", &alts, "2", Some(3)).await;
    assert_eq!(got.expect("resolved").slug, key("the-show-77"));
}

#[tokio::test]
async fn an_upstream_block_stops_the_walk_as_transient() {
    let provider = scripted(&[("english", Pool::Blocked), ("alt", Pool::Blocked)]);
    let alts = vec!["alt".to_string()];
    let (got, _) = run(&provider, "english", &alts, "2", Some(3)).await;
    let err = got.expect_err("blocked");
    assert!(!err.clean_miss);
    assert!(matches!(
        err.error,
        AniError::Network | AniError::Upstream { .. }
    ));
    // The walk stopped at the first refusal: one browse request only.
    assert_eq!(provider.searched().len(), 1);
}

/// Browse and the episode chain answer normally; every detail page
/// answers the interstitial. Counts browse requests so the test can
/// see whether the walk moved on to further aliases.
fn detail_refusing() -> TableProvider {
    TableProvider::new()
        .hits("the show", hits(&[("the-show-77", "The Show")]))
        .listing(
            77,
            vec![
                EpisodeRef {
                    id: 701,
                    number: 1,
                    number2: None,
                    former_tag: None,
                    title: None,
                },
                EpisodeRef {
                    id: 702,
                    number: 2,
                    number2: None,
                    former_tag: None,
                    title: None,
                },
                EpisodeRef {
                    id: 703,
                    number: 3,
                    number2: None,
                    former_tag: None,
                    title: None,
                },
            ],
        )
        .stream(702, "sub", MASTER)
        .years_default(Answer::fails(|| AniError::Upstream { status: 403 }))
}

#[tokio::test]
async fn a_detail_refusal_stops_the_alias_walk() {
    // The year probe runs before episode scoring, so a blocked client
    // hits the refusal on the very first candidate's detail page.
    // Continuing the walk would repeat the burst per alias — the walk
    // must stop at one browse, and the verdict stays transient.
    let client = detail_refusing();
    let mut sink = |_p: ProgressLine| {};
    let got = resolve_native(
        &client,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &["alias one".to_string(), "alias two".to_string()],
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: Some(2026),
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut sink,
    )
    .await;
    let err = got.expect_err("blocked");
    assert!(!err.clean_miss);
    assert!(
        matches!(err.error, AniError::Upstream { .. }),
        "got {:?}",
        err.error
    );
    assert_eq!(
        client.searched().len(),
        1,
        "the walk kept searching aliases past the refusal"
    );
}

#[tokio::test]
async fn a_stale_slug_pool_records_health_not_distress() {
    // Browse answers with a candidate whose episodes route 404s (a
    // stale slug): every probe was ANSWERED, so the walk's verdict
    // must be the answered dead end — NoResults without clean_miss —
    // and the breaker must record health. Classifying it as Network
    // let three such background resolves open the breaker against a
    // healthy provider. And it stays non-persistable: dead candidates
    // prove nothing about the show.
    let provider = scripted(&[("english", Pool::Hits(&[("stale-44", "Stale")]))]);
    let (got, _) = run(&provider, "english", &[], "2", Some(3)).await;
    let err = got.expect_err("dead pool");
    assert!(
        !err.clean_miss,
        "an all-404 pool must never persist absence"
    );
    assert!(
        matches!(err.error, AniError::NoResults),
        "got {:?}",
        err.error
    );
    assert!(matches!(
        crate::commands::play_native_outcome::breaker_outcome::<()>(
            crate::scraper::gate::ScrapePriority::Background,
            &Err(err)
        ),
        Some(crate::scraper::gate::ScrapeOutcome::Success)
    ));
}

#[tokio::test]
async fn a_clean_all_empty_walk_is_the_only_persistable_miss() {
    let provider = scripted(&[]);
    let alts = vec!["other".to_string()];
    let (got, _) = run(&provider, "nothing", &alts, "2", Some(3)).await;
    let err = got.expect_err("no match");
    assert!(err.clean_miss);
    assert!(matches!(err.error, AniError::NoResults));
}

#[tokio::test(start_paused = true)]
async fn a_recovered_breaker_resolves_through_the_fetch_admission() {
    // The walk's own pre-flight admit consumed the sole half-open
    // trial, so the search's per-fetch admission saw an outstanding
    // trial and returned Network without contacting the provider —
    // and recording that failure re-opened the breaker, locking
    // background resolution out of recovery entirely. Admission
    // belongs to the fetch alone; a recovered background chain must
    // reach the provider end to end.
    let provider = scripted(&[("the show", THE_SHOW)]);
    let gate = crate::scraper::gate::ScraperGate::new();
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    tokio::time::sleep(crate::scraper::gate::BREAKER_COOLDOWN + std::time::Duration::from_secs(1))
        .await;
    let client = Gated::new(
        &provider,
        Some(&gate),
        crate::scraper::gate::ScrapePriority::Background,
    );
    let mut sink = |_p: ProgressLine| {};
    let got = resolve_native(
        &client,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &[],
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut sink,
    )
    .await;
    assert!(got.is_ok(), "the recovered chain must resolve");
    assert!(
        provider.asked().len() >= 3,
        "the whole chain reached the provider, not just the trial"
    );
}

#[tokio::test]
async fn a_refused_gate_keeps_every_provider_request_from_running() {
    // Background priority against an open breaker: every per-fetch
    // admission refuses before the transport, so the walk ends in
    // the transient Network verdict with zero provider requests.
    let provider = scripted(&[("the show", THE_SHOW)]);
    let gate = crate::scraper::gate::ScraperGate::new();
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    let client = Gated::new(
        &provider,
        Some(&gate),
        crate::scraper::gate::ScrapePriority::Background,
    );
    let mut sink = |_p: ProgressLine| {};
    let got = resolve_native(
        &client,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &[],
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut sink,
    )
    .await;
    let err = got.expect_err("refused");
    assert!(!err.clean_miss);
    // The refusal identity survives the walk: reported as Network it
    // would be recorded as an upstream failure and keep extending
    // the open breaker's cooldown.
    assert!(
        matches!(err.error, AniError::GateRefused),
        "got {:?}",
        err.error
    );
    assert!(
        provider.asked().is_empty(),
        "no provider request may run while the gate refuses"
    );
}

/// The show was found; the episode was not — or has no stream in
/// the mode. That is the episode's verdict, not the title's: it
/// surfaces as its own error, so the page can say the episode is
/// unavailable instead of that the title is not in the catalogue.
/// Never the persistable clean miss.
#[tokio::test]
async fn an_unlisted_episode_is_a_dead_end_not_absence() {
    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, _) = run(&provider, "the show", &[], "9", Some(3)).await;
    let err = got.expect_err("unlisted episode");
    assert!(!err.clean_miss);
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
}

#[tokio::test]
async fn a_mode_without_embed_is_a_dead_end_not_absence() {
    let provider = scripted(&[("the show", THE_SHOW)]);
    let client = &provider;
    let mut sink = |_p: ProgressLine| {};
    let got = resolve_native(
        &client,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &[],
            episode: "2",
            mode: "dub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut sink,
    )
    .await;
    let err = got.expect_err("no dub embed");
    assert!(!err.clean_miss);
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "{:?}",
        err.error
    );
}

#[tokio::test]
async fn a_continuation_entry_maps_kitsu_numbers_onto_its_own() {
    // A provider can number a later cour cumulatively: TYBW's fourth
    // part listed as episodes 41 and 42, while Kitsu (and so every episode the
    // UI can request) numbers the same cour 1..13. Episode "1" must
    // land on the entry's first listed episode, and the cap must come
    // back in the request's numbering — 2 aired — not the provider's
    // raw 42, or the strip unlocks eleven episodes that don't exist.
    let provider = scripted(&[("sequel", Pool::Hits(&[("the-sequel-88", "The Sequel")]))]);
    let (got, _) = run(&provider, "the sequel", &[], "1", None).await;
    let resolved = got.expect("episode 1 resolves through the offset");
    assert_eq!(resolved.slug, key("the-sequel-88"));
    assert_eq!(resolved.master_url, "https://cdn.example/x/master.m3u8");
    assert_eq!(resolved.episode_cap, Some(2));
}

#[tokio::test]
async fn a_continuation_resolve_reports_its_numbering_offset() {
    // The history file speaks the provider's numbering — a resume
    // looks the stored ep_no up in the provider's episode list — so
    // the history writers need the shift the
    // resolver already computed, or a GUI-written continuation row
    // (Kitsu "1" for provider 41) vanishes from its resume list.
    let provider = scripted(&[("sequel", Pool::Hits(&[("the-sequel-88", "The Sequel")]))]);
    let (got, _) = run(&provider, "the sequel", &[], "1", None).await;
    assert_eq!(got.expect("resolved").numbering_offset, 40);

    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, _) = run(&provider, "the show", &[], "2", Some(3)).await;
    assert_eq!(got.expect("resolved").numbering_offset, 0);
}

#[tokio::test]
async fn a_continuation_entry_still_rejects_numbers_past_its_tail() {
    // Kitsu episode 3 would map to provider 43 — not aired, not
    // listed. The dead-end classification must survive the offset.
    let provider = scripted(&[("sequel", Pool::Hits(&[("the-sequel-88", "The Sequel")]))]);
    let (got, _) = run(&provider, "the sequel", &[], "3", None).await;
    let err = got.expect_err("episode 3 has not aired");
    assert!(!err.clean_miss);
    assert!(
        matches!(err.error, AniError::EpisodeUnavailable),
        "the entry was found; the number past its tail is the episode's verdict: {:?}",
        err.error
    );
}

#[tokio::test]
async fn a_decimal_episode_tag_resolves_through_number2() {
    // Availability advertises fractional extras ("3.5" recaps); the
    // strip renders them and the click sends the tag verbatim. The
    // integer parse alone rejected every such click as NoResults —
    // moving play native made all surfaced decimal episodes
    // unplayable. A request that is not an integer must match the
    // listing's number2 tag instead.
    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, _) = run(&provider, "the show", &[], "2.5", Some(3)).await;
    let resolved = got.expect("the decimal tag resolves via number2");
    assert_eq!(resolved.master_url, "https://cdn.example/x/master.m3u8");
}

/// One matched show whose episode chain answers as configured: the
/// browse and episodes routes serve a healthy pick, the languages
/// route answers with `chain` — a status for an HTTP answer, `None`
/// for a transport death. The query log tells the walk-continuation
/// story.
fn chain_fate(chain: Option<u16>) -> TableProvider {
    match chain {
        Some(status) => chain_fails(move || AniError::Upstream { status }),
        None => chain_fails(|| AniError::Network),
    }
}

/// [`chain_fate`] with the stream route failing however `make` says.
fn chain_fails(make: impl Fn() -> AniError + Send + Sync + 'static) -> TableProvider {
    let fate = Answer::fails(make);
    TableProvider::new()
        .hits("the show", hits(&[("the-show-77", "The Show")]))
        .listing(
            77,
            vec![
                EpisodeRef {
                    id: 701,
                    number: 1,
                    number2: None,
                    former_tag: None,
                    title: None,
                },
                EpisodeRef {
                    id: 702,
                    number: 2,
                    number2: None,
                    former_tag: None,
                    title: None,
                },
            ],
        )
        .stream_from(702, "sub", fate)
}

async fn run_chain(fate: &TableProvider) -> std::result::Result<NativeResolved, NativeError> {
    resolve_native(
        fate,
        NativeResolveRequest {
            title: "the show",
            alt_titles: &["fallback name".to_string()],
            episode: "2",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(2),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
}

/// First alias dies on transport; the second answers a clean
/// no-results page — and stamps when it was asked. Reports a fixed
/// per-attempt start the way the gated transport does.
fn first_alias_dies(started: tokio::time::Instant) -> TableProvider {
    TableProvider::new()
        .hits("dead alias", Answer::fails(|| AniError::Network))
        .stamped(started)
}

#[tokio::test]
async fn the_transient_verdict_carries_the_failing_attempts_instant() {
    // The aggregate Network verdict is evidence about the attempt
    // that FAILED, not about whatever the chain fetched last: a
    // recovery recorded between the failing alias and a later clean
    // one must be able to discard the stale failure, and it keys on
    // the instant the record carries. The error therefore names the
    // failing attempt's own moment.
    let started = tokio::time::Instant::now();
    let fetch = first_alias_dies(started);
    let client = &fetch;
    let ne = resolve_native(
        &client,
        NativeResolveRequest {
            title: "dead alias",
            alt_titles: &["clean alias".to_string()],
            episode: "1",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(2),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
    .expect_err("nothing resolved");
    assert!(matches!(ne.error, crate::error::AniError::Network));
    let failed_at = ne
        .failed_at
        .expect("the aggregate verdict names its failing attempt");
    let second = self::second_stamp(&fetch);
    assert!(
        failed_at <= second,
        "the stamp must be the failing attempt, not the chain's tail"
    );
    // And it must be the attempt's post-admission START — the gated
    // transport's own stamp — not the moment the failure was
    // observed: a fetch that began before a concurrent recovery but
    // failed after it must still read as pre-recovery.
    assert_eq!(
        failed_at, started,
        "the stamp must be the transport's per-attempt start"
    );
}

fn second_stamp(fetch: &TableProvider) -> tokio::time::Instant {
    fetch
        .asked_at()
        .into_iter()
        .find_map(|(a, at)| matches!(&a, Asked::Search(q) if q == "clean alias").then_some(at))
        .expect("the walk reached the second alias")
}

/// A pool whose every episodes probe dies mid-fetch — the pick's
/// own transport verdict, distinct from the answered 404s the
/// stale-slug test drives.
fn dead_probes() -> TableProvider {
    TableProvider::new()
        .search_default(hits(&[("dead-66", "Dead Pool")]))
        .listings_default(Answer::fails(|| AniError::Network))
        .years_default(Answer::fails(|| AniError::Network))
}

#[tokio::test]
async fn a_transport_dead_pick_leaves_a_transient_verdict() {
    // The walk hears the pick's transport death as weather, not as
    // an answer: the exhausted walk reports the transient Network
    // verdict, never the persistable miss.
    let client = dead_probes();
    let ne = resolve_native(
        &client,
        NativeResolveRequest {
            title: "dead pool",
            alt_titles: &[],
            episode: "1",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(2),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
    .expect_err("nothing resolved");
    assert!(
        matches!(ne.error, crate::error::AniError::Network),
        "expected the transient verdict, got {:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
}

#[tokio::test]
async fn a_blocked_episode_chain_stops_the_walk() {
    // A 429 on the languages fetch is the provider blocking this
    // client, and each further alias would repeat the burst. The
    // walk must end with the refusal's identity — never a clean
    // miss — and the fallback title must never be searched.
    let fate = chain_fate(Some(429));
    let ne = run_chain(&fate).await.expect_err("the block surfaces");
    assert!(
        matches!(ne.error, crate::error::AniError::Upstream { status: 429 }),
        "expected the refusal verbatim, got {:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
    let log = fate.searched();
    assert!(
        !log.iter().any(|u| u.contains("fallback")),
        "a blocked chain must not walk on to the next alias: {log:?}"
    );
}

#[tokio::test]
async fn a_failure_in_the_episode_chain_that_is_not_an_answer_is_the_stream_servers() {
    // A connection dying mid-chain, a host timing out, a page the
    // client could not read: none proves anything about the show, so
    // the walk moves to the next alias. When no alias resolves, the
    // verdict is the stream server not serving — the show was found,
    // which is what the user is told — and never the failure under
    // its own name: the transport failure's copy sends the user after
    // a connection the searches got through on, and the parse
    // failure's says the app could not read a provider it read all
    // the way to the stream server. The verdict stays transient, so
    // the caller never persists it, and distress, as the failures it
    // stands for were.
    for (what, fate) in [
        ("a dropped connection", chain_fate(None)),
        // A host that stalled on a request the gate had admitted: the
        // provider stamps the attempt, as the production transport
        // does. Unstamped, a timeout is one no attempt produced, and
        // keeps its name.
        (
            "a timeout",
            chain_fails(|| AniError::Timeout).stamped(tokio::time::Instant::now()),
        ),
        (
            "an unreadable page",
            chain_fails(|| AniError::ParseFailed {
                detail: "hianime embed page on zokoanime.video: the payload marker is missing"
                    .into(),
            }),
        ),
    ] {
        let ne = run_chain(&fate).await.expect_err("nothing resolved");
        assert!(
            matches!(ne.error, AniError::StreamServerFailed { .. }),
            "{what}: expected the stream server's failure, got {:?}",
            ne.error
        );
        assert!(!ne.clean_miss, "{what}");
        let log = fate.searched();
        assert!(
            log.iter().any(|u| u.contains("fallback")),
            "{what} keeps the walk going: {log:?}"
        );
        assert!(
            matches!(
                crate::commands::play_native_outcome::breaker_outcome::<()>(
                    crate::scraper::gate::ScrapePriority::Interactive,
                    &Err(ne),
                ),
                Some(crate::scraper::gate::ScrapeOutcome::Failure)
            ),
            "{what}: the breaker hears distress, as it did under the failure's own name"
        );
    }
}

/// A chain verdict the provider stamps no attempt on — its own walk
/// cut a server off while the gate still held the request, so no host
/// failed — reaches the breaker as the deadline's shape: the resolve
/// walk keeps its name and its missing stamp, moves on to the next
/// alias as it does for any transient failure, and a paced background
/// resolve records nothing on it, where the stream server's verdict
/// would have been distress without a request reaching the provider.
#[tokio::test]
async fn a_chain_timeout_no_attempt_produced_records_nothing_on_a_background_walk() {
    let fate = chain_fails(|| AniError::Timeout);
    let ne = run_chain(&fate).await.expect_err("nothing resolved");
    assert!(
        matches!(ne.error, AniError::Timeout),
        "the deadline's shape, under its own name: {:?}",
        ne.error
    );
    assert!(ne.failed_at.is_none(), "no attempt produced the verdict");
    assert!(!ne.clean_miss);
    let log = fate.searched();
    assert!(
        log.iter().any(|u| u.contains("fallback")),
        "the walk went on to the next alias: {log:?}"
    );
    assert!(
        crate::commands::play_native_outcome::breaker_outcome::<()>(
            crate::scraper::gate::ScrapePriority::Background,
            &Err(ne),
        )
        .is_none(),
        "a paced background resolve records nothing on it"
    );
}

/// The searches themselves answered pages the client could not read
/// — the site changed shape, or a redirect served another site's page
/// — on every alias. The site answered, so the verdict is the parse
/// failure under its own name, never the transport failure whose copy
/// tells the user to check a connection that reached the site.
#[tokio::test]
async fn a_search_the_client_could_not_read_is_not_the_connection() {
    let fetch = TableProvider::new()
        .hits(
            "title",
            Answer::fails(|| AniError::ParseFailed {
                detail: "the page is not the search shape".into(),
            }),
        )
        .hits(
            "alias",
            Answer::fails(|| AniError::ParseFailed {
                detail: "the page is not the search shape".into(),
            }),
        );
    let (got, _) = run(&fetch, "title", &["alias".to_string()], "1", Some(2)).await;
    let ne = got.expect_err("nothing resolved");
    assert!(
        matches!(ne.error, AniError::ParseFailed { .. }),
        "expected the parse failure under its own name, got {:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
    assert_eq!(fetch.searched().len(), 2, "both aliases were searched");
}

/// One alias's search died on transport; another alias found the show
/// and its chain did not serve. Whichever came first, the verdict is
/// the chain's: the show was found, and the connection the search
/// blames is the one the other search got through on.
#[tokio::test]
async fn a_chain_failure_outranks_a_search_failure_on_another_alias() {
    let dead_then_found =
        chain_fails(|| AniError::Network).hits("dead", Answer::fails(|| AniError::Network));
    let (got, _) = run(
        &dead_then_found,
        "dead alias",
        &["the show".to_string()],
        "2",
        Some(2),
    )
    .await;
    let ne = got.expect_err("nothing resolved");
    assert!(
        matches!(ne.error, AniError::StreamServerFailed { .. }),
        "search died first: {:?}",
        ne.error
    );
    let found_then_dead =
        chain_fails(|| AniError::Network).hits("dead", Answer::fails(|| AniError::Network));
    let (got, _) = run(
        &found_then_dead,
        "the show",
        &["dead alias".to_string()],
        "2",
        Some(2),
    )
    .await;
    let ne = got.expect_err("nothing resolved");
    assert!(
        matches!(ne.error, AniError::StreamServerFailed { .. }),
        "chain failed first: {:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
}

#[tokio::test]
async fn an_answered_upstream_status_in_the_episode_chain_survives_alias_exhaustion() {
    // The embed step answered a 401 — the host rejecting this
    // request, neither a block nor absence. The walk goes on to the
    // next alias as it would from transport weather, and when no
    // alias resolves the verdict is that status, not the transport
    // failure the walk used to substitute: the breaker reads a
    // non-blocking status as the provider answering, and read as a
    // transport failure a run of such rejections would open the
    // provider's breaker.
    let fate = chain_fate(Some(401));
    let ne = run_chain(&fate).await.expect_err("nothing resolved");
    assert!(
        matches!(ne.error, crate::error::AniError::Upstream { status: 401 }),
        "the status survives alias exhaustion, got {:?}",
        ne.error
    );
    assert!(!ne.clean_miss, "the show was found; nothing persists");
    assert!(
        matches!(
            crate::commands::play_native_outcome::breaker_outcome::<()>(
                crate::scraper::gate::ScrapePriority::Interactive,
                &Err(ne),
            ),
            Some(crate::scraper::gate::ScrapeOutcome::Success)
        ),
        "the provider answered; the breaker hears health"
    );
    let log = fate.searched();
    assert!(
        log.iter().any(|u| u.contains("fallback")),
        "an answered status keeps the walk going: {log:?}"
    );
}

#[tokio::test]
async fn the_resolve_names_the_matched_rows_slot_and_tag() {
    // The resolve names the matched row by its slot — the integer
    // `number` field the provider's episode list is built from — and
    // its display tag: the history writer reads the app's own number
    // for the episode from the two.
    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, _) = run(&provider, "the show", &[], "2.5", Some(3)).await;
    let resolved = got.expect("resolved");
    assert_eq!(resolved.resolved_slot, 3);
    assert_eq!(resolved.resolved_tag.as_deref(), Some("2.5"));
    let (got, _) = run(&provider, "the show", &[], "2", Some(3)).await;
    let resolved = got.expect("resolved");
    assert_eq!(resolved.resolved_slot, 2);
    assert_eq!(resolved.resolved_tag, None);
}

#[tokio::test]
async fn the_resolve_carries_the_listings_fractional_tags() {
    // The availability stamp after a successful play writes from
    // what the resolve already paid for. The listing's decimal
    // display tags are the extras that stamp must advertise — and
    // they are the very tags a later fractional play will match
    // against number2, so no other source can be more authoritative.
    let provider = scripted(&[("the show", THE_SHOW)]);
    let (got, _) = run(&provider, "the show", &[], "2", Some(3)).await;
    let resolved = got.expect("resolved");
    assert_eq!(resolved.extra_tags, vec!["2.5".to_string()]);
}

#[tokio::test]
async fn an_answered_episode_dead_end_keeps_the_alias_walk_going() {
    // The canonical pool picks a count-compatible but stale
    // candidate whose requested episode's languages 404 — an
    // ANSWERED dead end. Exiting the whole resolution there means a
    // later fallback title can never reach the correct candidate,
    // although the surrounding loop exists precisely to walk those
    // aliases. Blocks and refusals still stop the walk; transport
    // failures stay transient.
    // Each pool's hit is named as the entry by the title searched: with
    // no count and no year, nothing else vouches for a hit.
    let provider = scripted(&[
        ("The Show", THE_SHOW),
        ("The Sequel", Pool::Hits(&[("the-sequel-88", "The Sequel")])),
    ]);
    // Episode 1 on the-show-77 maps to id 701, whose languages
    // route the stub does not serve (404); the sequel's provider
    // number 41 (kitsu 1 + offset 40) resolves via 8841.
    let (got, _) = run(
        &provider,
        "The Show",
        &["The Sequel".to_string()],
        "1",
        None,
    )
    .await;
    let resolved = got.expect("the alias walk must reach the sequel");
    assert_eq!(resolved.slug, key("the-sequel-88"));
}

/// A transport whose every request hangs forever — the provider
/// accepting connections but never answering.
fn stalling() -> TableProvider {
    TableProvider::new().stalling()
}

#[tokio::test(start_paused = true)]
async fn a_stalled_provider_cannot_outlive_the_resolve_deadline() {
    // Per-request timeouts bound one fetch, not the resolution: five
    // candidate probes per alias times the alias walk can stall for
    // minutes while the gate's half-open trial goes stale at 90
    // seconds and a second trial starts behind the still-running
    // first. The whole resolution gets one deadline; elapsing it is
    // the stall's own identity — weather, never a persistable miss.
    let client = stalling();
    let err = resolve_native_bounded(
        &client,
        NativeResolveRequest {
            title: "the show",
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
        &mut |_| {},
    )
    .await
    .expect_err("a stalled provider must hit the deadline");
    assert!(matches!(err.error, AniError::Timeout));
    assert!(!err.clean_miss);
}

#[test]
fn the_resolve_deadline_stays_inside_the_half_open_trial_window() {
    // The deadline exists to keep one resolve inside its own
    // half-open trial sanction; at or past the stale window a second
    // trial can start behind a live first one, which is exactly the
    // overlap the sanction chain forbids.
    assert!(RESOLVE_DEADLINE < crate::scraper::gate::HALF_OPEN_TRIAL_STALE);
}

// ── the source's referer survives the walk ──────────────────────────

/// A provider whose CDN wants the embed origin as Referer: the walk
/// must carry it out with the master URL, or every consumer of the
/// resolve — session, cache row, downloader, handoff — sends none and
/// the stream that just validated fails to play.
struct RefererProvider(crate::scraper::provider::ProviderId);

#[async_trait::async_trait]
impl crate::scraper::provider::Provider for RefererProvider {
    fn id(&self) -> crate::scraper::provider::ProviderId {
        self.0
    }
    async fn search(
        &self,
        _q: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::BrowseHit>> {
        Ok(vec![crate::scraper::provider::BrowseHit {
            slug: "the-show-77".into(),
            title: "The Show".into(),
            kind: None,
            jname: None,
        }])
    }
    async fn episodes(
        &self,
        _s: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::EpisodeRef>> {
        Ok(vec![crate::scraper::provider::EpisodeRef {
            id: 1,
            number: 1,
            number2: None,
            former_tag: None,
            title: None,
        }])
    }
    async fn has_mode(&self, _e: u64, _m: &str) -> crate::error::Result<bool> {
        Ok(true)
    }
    async fn master_playlist_url(
        &self,
        _e: u64,
        _m: &str,
    ) -> crate::error::Result<crate::scraper::provider::StreamSource> {
        Ok(crate::scraper::provider::StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: Some("https://embed.example/".into()),
            subtitles: vec![crate::scraper::provider::SubtitleTrack {
                lang: "en".into(),
                label: "English".into(),
                default: true,
                url: "https://cdn.example/x/subs/en.vtt".into(),
            }],
            separate_audio: false,
        })
    }
    async fn playlist(&self, _u: &str, _r: Option<&str>) -> crate::error::Result<String> {
        Ok("#EXTM3U\n".into())
    }
    async fn detail_year(&self, _s: &str) -> crate::error::Result<Option<u32>> {
        Ok(None)
    }
    // The page lists a genre, as the site's show pages do: an undated
    // pick reads the page of the listing it serves.
    async fn detail_page(
        &self,
        _s: &str,
    ) -> crate::error::Result<crate::scraper::provider::EntryPage> {
        Ok(crate::scraper::provider::EntryPage {
            genres: vec![crate::scraper::table_provider::LISTED_GENRE.to_string()],
            ..Default::default()
        })
    }
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        None
    }
}

#[tokio::test]
async fn a_resolved_play_carries_the_sources_referer() {
    let req = NativeResolveRequest {
        title: "The Show",
        alt_titles: &[],
        episode: "1",
        mode: "sub",
        quality: "best",
        wanted: crate::scraper::track_preference::Wanted::locale("en"),
        expected_count: Some(1),
        year: None,
        subtype: None,
        version: None,
        stamps_beside: None,
        tail: None,
        heard: None,
    };
    let native = resolve_native(
        &RefererProvider(crate::scraper::provider::ProviderId::TestA),
        req,
        &mut |_| {},
    )
    .await
    .expect("resolved");
    assert_eq!(native.master_url, "https://cdn.example/x/master.m3u8");
    assert_eq!(native.referer.as_deref(), Some("https://embed.example/"));
    assert_eq!(
        native
            .subtitles
            .iter()
            .map(|t| t.url.as_str())
            .collect::<Vec<_>>(),
        ["https://cdn.example/x/subs/en.vtt"],
        "sidecar tracks are part of what the resolve hands every consumer"
    );
}

// ── the track cap is applied where the resolve is built ────────────

/// A provider whose listing carries whatever tracks the test hands
/// it — a listing padded past the cap, with the default anywhere.
struct ListingProvider(Vec<crate::scraper::provider::SubtitleTrack>);

#[async_trait::async_trait]
impl crate::scraper::provider::Provider for ListingProvider {
    fn id(&self) -> crate::scraper::provider::ProviderId {
        crate::scraper::provider::ProviderId::TestA
    }
    async fn search(
        &self,
        _q: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::BrowseHit>> {
        Ok(vec![crate::scraper::provider::BrowseHit {
            slug: "the-show-77".into(),
            title: "The Show".into(),
            kind: None,
            jname: None,
        }])
    }
    async fn episodes(
        &self,
        _s: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::EpisodeRef>> {
        Ok(vec![crate::scraper::provider::EpisodeRef {
            id: 1,
            number: 1,
            number2: None,
            former_tag: None,
            title: None,
        }])
    }
    async fn has_mode(&self, _e: u64, _m: &str) -> crate::error::Result<bool> {
        Ok(true)
    }
    async fn master_playlist_url(
        &self,
        _e: u64,
        _m: &str,
    ) -> crate::error::Result<crate::scraper::provider::StreamSource> {
        Ok(crate::scraper::provider::StreamSource {
            master_url: "https://cdn.example/x/master.m3u8".into(),
            referer: Some("https://embed.example/".into()),
            subtitles: self.0.clone(),
            separate_audio: false,
        })
    }
    async fn playlist(&self, _u: &str, _r: Option<&str>) -> crate::error::Result<String> {
        Ok("#EXTM3U\n".into())
    }
    async fn detail_year(&self, _s: &str) -> crate::error::Result<Option<u32>> {
        Ok(None)
    }
    // The page lists a genre, as the site's show pages do: an undated
    // pick reads the page of the listing it serves.
    async fn detail_page(
        &self,
        _s: &str,
    ) -> crate::error::Result<crate::scraper::provider::EntryPage> {
        Ok(crate::scraper::provider::EntryPage {
            genres: vec![crate::scraper::table_provider::LISTED_GENRE.to_string()],
            ..Default::default()
        })
    }
    fn last_attempt_at(&self) -> Option<tokio::time::Instant> {
        None
    }
}

fn listing_track(n: usize, default: bool) -> crate::scraper::provider::SubtitleTrack {
    crate::scraper::provider::SubtitleTrack {
        lang: format!("l{n}"),
        label: format!("Track {n}"),
        default,
        url: format!("https://cdn.example/x/subs/{n}.vtt"),
    }
}

fn listing_request() -> NativeResolveRequest<'static> {
    NativeResolveRequest {
        title: "The Show",
        alt_titles: &[],
        episode: "1",
        mode: "sub",
        quality: "best",
        wanted: crate::scraper::track_preference::Wanted::locale("en"),
        expected_count: Some(1),
        year: None,
        subtype: None,
        version: None,
        stamps_beside: None,
        tail: None,
        heard: None,
    }
}

/// The cap is applied once, where the resolve is built, so every
/// consumer of the resolve — the cache row, the handoffs' argv, the
/// session, the download — shares one bound instead of each guarding
/// (or forgetting to guard) its own. The provider's default track is
/// kept even when the listing puts it past the cap.
#[tokio::test]
async fn a_listing_past_the_cap_is_bounded_where_the_resolve_is_built_and_keeps_its_default() {
    use crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    let total = SUBTITLE_TRACK_CAP + 5;
    let tracks: Vec<_> = (0..total)
        .map(|n| listing_track(n, n == total - 1))
        .collect();
    let native = resolve_native(&ListingProvider(tracks), listing_request(), &mut |_| {})
        .await
        .expect("resolved");
    assert_eq!(native.subtitles.len(), SUBTITLE_TRACK_CAP);
    let kept: Vec<&str> = native.subtitles.iter().map(|t| t.lang.as_str()).collect();
    let expected: Vec<String> = (0..SUBTITLE_TRACK_CAP - 1)
        .map(|n| format!("l{n}"))
        .chain(std::iter::once(format!("l{}", total - 1)))
        .collect();
    assert_eq!(
        kept, expected,
        "tracks of no known language: the first in listing order, the default kept among them"
    );
    assert!(
        native.subtitles.last().is_some_and(|t| t.default),
        "the provider's default is kept past the cap"
    );
}

/// The projections built from a resolve carry the same bound as the
/// resolve: the cache row that an opted-in cache hit later checks
/// track by track, and the handoff's argv that every URL lands in.
#[tokio::test]
async fn the_cache_row_and_the_launch_built_from_a_resolve_share_the_bound() {
    use crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    let tracks: Vec<_> = (0..SUBTITLE_TRACK_CAP * 3)
        .map(|n| listing_track(n, n == 0))
        .collect();
    let native = resolve_native(&ListingProvider(tracks), listing_request(), &mut |_| {})
        .await
        .expect("resolved");
    let row = crate::commands::play::cached_resolution_for(&native);
    assert_eq!(row.subtitles.len(), SUBTITLE_TRACK_CAP);
    let args: crate::commands::play::PlayArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show",
        "episode": "1",
        "mode": "sub",
    }))
    .expect("args");
    let cfg = crate::config::Config::default();
    let launch = crate::commands::play_handoff::launch_args_for(native, &args, &cfg);
    assert_eq!(launch.subtitle_urls.len(), SUBTITLE_TRACK_CAP);
}

/// The resolved play's id says whose it is: every provider's key
/// carries its label — and the resolve names the provider that
/// answered, for the breaker and the progress lines that come next.
#[tokio::test]
async fn a_resolved_play_is_keyed_by_the_providers_show_key() {
    let req = NativeResolveRequest {
        title: "The Show",
        alt_titles: &[],
        episode: "1",
        mode: "sub",
        quality: "best",
        wanted: crate::scraper::track_preference::Wanted::locale("en"),
        expected_count: Some(1),
        year: None,
        subtype: None,
        version: None,
        stamps_beside: None,
        tail: None,
        heard: None,
    };
    for provider in [
        crate::scraper::provider::ProviderId::Hianime,
        crate::scraper::provider::ProviderId::TestA,
    ] {
        let resolved = resolve_native(&RefererProvider(provider), req, &mut |_| {})
            .await
            .expect("resolved");
        assert_eq!(resolved.slug, format!("{}:the-show-77", provider.label()));
        assert_eq!(resolved.provider, provider);
    }
}

// ── the episode step's own verdict ─────────────────────────────────

/// A provider whose listing is one episode and whose embed step
/// answers "no stream": the two answered dead ends the episode step
/// can reach.
struct NoStreamProvider;

#[async_trait::async_trait]
impl crate::scraper::provider::Provider for NoStreamProvider {
    fn id(&self) -> crate::scraper::provider::ProviderId {
        crate::scraper::provider::ProviderId::Hianime
    }
    async fn search(
        &self,
        _q: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::BrowseHit>> {
        unreachable!()
    }
    async fn episodes(
        &self,
        _s: &str,
    ) -> crate::error::Result<Vec<crate::scraper::provider::EpisodeRef>> {
        unreachable!()
    }
    async fn has_mode(&self, _e: u64, _m: &str) -> crate::error::Result<bool> {
        unreachable!()
    }
    async fn master_playlist_url(
        &self,
        _e: u64,
        _m: &str,
    ) -> crate::error::Result<crate::scraper::provider::StreamSource> {
        Err(AniError::NoResults)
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

fn one_episode_show() -> crate::commands::play_native::PickedShow {
    crate::commands::play_native::PickedShow {
        hit: crate::scraper::provider::BrowseHit {
            slug: "the-show-77".into(),
            title: "The Show".into(),
            kind: None,
            jname: None,
        },
        episodes: vec![crate::scraper::provider::EpisodeRef {
            id: 1,
            number: 1,
            number2: None,
            former_tag: None,
            title: None,
        }],
        stitched: false,
        versions: Vec::new(),
        unread_past: None,
    }
}

/// The episode step answers its own verdict — the show is there,
/// this episode is not — whether the listing lacks the episode or
/// the embed step has no stream for it, so every caller that walks
/// the chain directly, not only the native resolve, ranks it as the
/// episode's and never as a title miss.
#[tokio::test]
async fn the_episode_step_answers_the_episodes_verdict_directly() {
    let provider = NoStreamProvider;
    let picked = one_episode_show();
    let unlisted = crate::commands::play_native_episode::resolve_episode(
        &provider,
        &picked,
        "9",
        "sub",
        "best",
        crate::scraper::track_preference::Wanted::locale("en"),
    )
    .await
    .expect_err("no ninth episode");
    assert!(
        matches!(unlisted.error, AniError::EpisodeUnavailable),
        "{:?}",
        unlisted.error
    );
    assert!(!unlisted.clean_miss);
    let no_stream = crate::commands::play_native_episode::resolve_episode(
        &provider,
        &picked,
        "1",
        "sub",
        "best",
        crate::scraper::track_preference::Wanted::locale("en"),
    )
    .await
    .expect_err("no stream for the first");
    assert!(
        matches!(no_stream.error, AniError::EpisodeUnavailable),
        "{:?}",
        no_stream.error
    );
    assert!(!no_stream.clean_miss);
}

/// Steel Ball Run's first episode lists 33 subtitle tracks, and the
/// cap of 16 cut it alphabetically: Portuguese, Spanish, Russian and
/// Japanese were among the 17 dropped. A listing that long is kept
/// whole.
#[tokio::test]
async fn a_listing_of_every_language_a_provider_offers_is_kept_whole() {
    let tracks: Vec<_> = (0..33).map(|n| listing_track(n, n == 7)).collect();
    let native = resolve_native(
        &ListingProvider(tracks.clone()),
        listing_request(),
        &mut |_| {},
    )
    .await
    .expect("resolved");
    assert_eq!(native.subtitles, tracks);
}

/// Past the cap the user's language is kept wherever the listing puts
/// it: a Brazilian user's track at the end of a listing longer than
/// the cap survives, and so does the default.
#[tokio::test]
async fn past_the_cap_the_users_language_is_kept_wherever_the_listing_puts_it() {
    use crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    let total = SUBTITLE_TRACK_CAP + 6;
    let mut tracks: Vec<_> = (0..total)
        .map(|n| listing_track(n, n == total - 2))
        .collect();
    tracks[total - 1].lang = "pt-BR".into();
    let req = NativeResolveRequest {
        wanted: crate::scraper::track_preference::Wanted::locale("pt-BR"),
        ..listing_request()
    };
    let native = resolve_native(&ListingProvider(tracks.clone()), req, &mut |_| {})
        .await
        .expect("resolved");
    assert_eq!(native.subtitles.len(), SUBTITLE_TRACK_CAP);
    assert!(
        native.subtitles.iter().any(|t| t.lang == "pt-BR"),
        "the user's language kept"
    );
    assert!(
        native.subtitles.iter().any(|t| t.default),
        "the default kept"
    );
    let urls: Vec<&str> = native.subtitles.iter().map(|t| t.url.as_str()).collect();
    let mut in_order = urls.clone();
    in_order.sort_by_key(|u| tracks.iter().position(|t| t.url == *u));
    assert_eq!(urls, in_order, "kept in the listing's order");
}

/// A listing that names one file twice keeps it once, and a default
/// flag on either copy stays with it.
#[tokio::test]
async fn a_file_listed_twice_is_kept_once() {
    let mut tracks: Vec<_> = (0..4).map(|n| listing_track(n, false)).collect();
    let mut again = tracks[1].clone();
    again.default = true;
    tracks.push(again);
    let native = resolve_native(&ListingProvider(tracks), listing_request(), &mut |_| {})
        .await
        .expect("resolved");
    let urls: Vec<&str> = native.subtitles.iter().map(|t| t.url.as_str()).collect();
    assert_eq!(
        urls,
        [
            "https://cdn.example/x/subs/0.vtt",
            "https://cdn.example/x/subs/1.vtt",
            "https://cdn.example/x/subs/2.vtt",
            "https://cdn.example/x/subs/3.vtt",
        ]
    );
    assert!(native.subtitles[1].default, "the copy's default flag kept");
}

mod each_file_once_props {
    use super::super::each_file_once;
    use crate::scraper::provider::SubtitleTrack;
    use proptest::prelude::*;

    /// Listings drawing their files from a few URLs, so repeats are
    /// common, with any default flags.
    fn listing() -> impl Strategy<Value = Vec<SubtitleTrack>> {
        proptest::collection::vec((0u8..6, any::<bool>()), 0..20).prop_map(|rows| {
            rows.into_iter()
                .enumerate()
                .map(|(i, (file, default))| SubtitleTrack {
                    lang: format!("l{i}"),
                    label: format!("Track {i}"),
                    default,
                    url: format!("https://cdn.example/subs/{file}.vtt"),
                })
                .collect()
        })
    }

    proptest! {
        /// Each file is kept once, at its first place, as the first
        /// copy listed it — except that it is a default when any copy
        /// was — and the order of first places is the listing's.
        #[test]
        fn each_file_is_kept_once_at_its_first_place(tracks in listing()) {
            let kept = each_file_once(tracks.clone());
            let mut firsts: Vec<&SubtitleTrack> = Vec::new();
            for t in &tracks {
                if !firsts.iter().any(|f| f.url == t.url) {
                    firsts.push(t);
                }
            }
            prop_assert_eq!(kept.len(), firsts.len());
            for (k, f) in kept.iter().zip(&firsts) {
                prop_assert_eq!(&k.url, &f.url);
                prop_assert_eq!(&k.lang, &f.lang);
                prop_assert_eq!(&k.label, &f.label);
                let any_default = tracks.iter().any(|t| t.url == f.url && t.default);
                prop_assert_eq!(k.default, any_default);
            }
        }
    }
}

/// Every alias's search met a host whose name did not resolve: the
/// walk's verdict is that lookup, host and all, so the play screen can
/// name the host — not the connection the generic copy would blame.
#[tokio::test]
async fn a_search_whose_host_did_not_resolve_keeps_the_host_in_the_verdict() {
    let unresolved = TableProvider::new()
        .hits(
            "the show",
            Answer::fails(|| AniError::DnsFailed {
                host: "hianime.invalid".into(),
            }),
        )
        .hits(
            "other alias",
            Answer::fails(|| AniError::DnsFailed {
                host: "hianime.invalid".into(),
            }),
        );
    let (got, _) = run(
        &unresolved,
        "the show",
        &["other alias".to_string()],
        "2",
        Some(2),
    )
    .await;
    let ne = got.expect_err("nothing resolved");
    assert!(
        matches!(&ne.error, AniError::DnsFailed { host } if host == "hianime.invalid"),
        "{:?}",
        ne.error
    );
    assert!(!ne.clean_miss, "a lookup that failed proves no absence");
}

/// A stream host on the episode's chain whose name did not resolve is
/// that lookup, not the stream server not serving: the user's DNS or
/// VPN refusing the host is what the advice has to name.
#[tokio::test]
async fn a_chain_host_that_did_not_resolve_is_named_past_the_episode_step() {
    let provider = chain_fails(|| AniError::DnsFailed {
        host: "cdn.invalid".into(),
    });
    let (got, _) = run(&provider, "the show", &[], "2", Some(2)).await;
    let ne = got.expect_err("nothing resolved");
    assert!(
        matches!(&ne.error, AniError::DnsFailed { host } if host == "cdn.invalid"),
        "{:?}",
        ne.error
    );
}

/// A pool whose every listing probe met a host whose name did not
/// resolve: the pick's transport verdict keeps that host, as the
/// search's would, rather than the bare connection failure the pick
/// stands in for its dead probes.
#[tokio::test]
async fn a_pick_whose_probes_did_not_resolve_keeps_the_host() {
    let client = TableProvider::new()
        .search_default(hits(&[("dead-66", "Dead Pool")]))
        .listings_default(Answer::fails(|| AniError::DnsFailed {
            host: "hianime.invalid".into(),
        }))
        .years_default(Answer::fails(|| AniError::DnsFailed {
            host: "hianime.invalid".into(),
        }));
    let ne = resolve_native(
        &client,
        NativeResolveRequest {
            title: "dead pool",
            alt_titles: &[],
            episode: "1",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(2),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
    .expect_err("nothing resolved");
    assert!(
        matches!(&ne.error, AniError::DnsFailed { host } if host == "hianime.invalid"),
        "{:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
}
