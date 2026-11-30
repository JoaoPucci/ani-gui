//! A show's extras — hianime's fractional recaps and OADs — beside a
//! direct route whose listing, numbered in whole episodes, names none.
//!
//! A save the direct route answered never stands as evidence that the
//! show has no extras: the probe, the play, the hand-off and the
//! download each keep the extras the row already holds, and a row with
//! none to keep says its extras are unread. An interactive probe reads
//! hianime's listing for them once, after it has answered; a failure
//! there records nothing and the next interactive probe asks again.
//! With hianime gone, every regular episode still plays, hands off and
//! downloads through the route, and the probe answers as fast as the
//! route does.

use super::*;

use crate::commands::availability::cache_key;
use crate::scraper::provider::{BrowseHit, EpisodeRef};
use crate::scraper::table_provider::TableProvider;

const SIMPLE_MASTER: &str = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\nv.m3u8\n";

/// Cowboy Bebop placed on the direct route, megaplay serving its
/// episode 1 in sub from a master on `hosts`, and hianime as `hianime`.
async fn bebop_on_the_hosts(
    kitsu: &MockServer,
    hosts: &MockServer,
    hianime: TableProvider,
) -> crate::scratch::Scratch<Arc<AppState>> {
    bebop(kitsu).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(hosts, 1, 26, true).await;
    hosts_page(hosts, 1, 1, true).await;
    let master = format!("{}/ep/master.m3u8", hosts.uri());
    Mock::given(method("GET"))
        .and(path("/stream/getSourcesNew"))
        .and(query_param("id", "41019"))
        .respond_with(
            ResponseTemplate::new(200).set_body_string(
                json!({ "sources": { "file": master }, "tracks": [] }).to_string(),
            ),
        )
        .mount(hosts)
        .await;
    Mock::given(method("GET"))
        .and(path("/ep/master.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(SIMPLE_MASTER))
        .mount(hosts)
        .await;
    Mock::given(method("GET"))
        .and(path("/ep/v.m3u8"))
        .respond_with(ResponseTemplate::new(200).set_body_string(
            "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\ns.ts\n#EXT-X-ENDLIST\n",
        ))
        .mount(hosts)
        .await;
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::new(hianime.answering_as(ProviderId::Hianime)));
    s
}

/// hianime as it lists Cowboy Bebop: twenty-six episodes and a recap
/// tagged `12.5`, every one in sub.
fn hianime_with_a_recap() -> TableProvider {
    let mut listing = crate::scraper::table_provider::listing_of(27, 26);
    listing.insert(
        12,
        EpisodeRef {
            id: 27_999,
            number: 13,
            number2: Some("12.5".into()),
            former_tag: None,
            title: None,
        },
    );
    let mut table = TableProvider::new()
        .search_default(vec![BrowseHit {
            slug: "cowboy-bebop-27".into(),
            title: "Cowboy Bebop".into(),
            kind: None,
            jname: None,
        }])
        .listing(27, listing);
    for n in 1..=26u64 {
        table = table.mode(27_000 + n, "sub", true);
    }
    table
}

/// The row an earlier hianime probe wrote: its count and its recap.
fn seed_hianime_row(s: &AppState) {
    let row: crate::commands::availability::AvailabilityResponse = serde_json::from_value(json!({
        "available": true,
        "episode_count": 26,
        "extra_episodes": ["12.5"],
        "episode_count_approximate": false,
        "provider": "hianime",
    }))
    .expect("row");
    crate::commands::availability::write_cache_full(s, "1", "sub", Some("finished"), &row);
}

/// The sub row as it is stored.
fn stored(s: &AppState) -> serde_json::Value {
    let body = crate::cache::meta_cache_get(&s.cache_pool, &cache_key("1", "sub"))
        .expect("read")
        .expect("a row");
    serde_json::from_str(&body).expect("json")
}

fn extras_of(row: &serde_json::Value) -> serde_json::Value {
    row["extra_episodes"].clone()
}

fn unread(row: &serde_json::Value) -> bool {
    row.get("extras_unread")
        .and_then(serde_json::Value::as_bool)
        .unwrap_or(false)
}

fn probe(background: bool, bypass_cache: bool) -> crate::commands::availability::AvailabilityArgs {
    serde_json::from_value(json!({
        "title": "Cowboy Bebop",
        "mode": "sub",
        "kitsu_id": "1",
        "episode_count": 26,
        "status": "finished",
        "background": background,
        "bypass_cache": bypass_cache
    }))
    .expect("args")
}

fn play_args() -> crate::commands::play::PlayArgs {
    serde_json::from_value(json!({
        "title": "Cowboy Bebop",
        "episode": "1",
        "mode": "sub",
        "quality": "best",
        "kitsu_id": "1",
        "episode_count": 26
    }))
    .expect("args")
}

/// Wait up to `limit` for `done` to hold of the stored row.
async fn row_comes_to(
    s: &AppState,
    limit: std::time::Duration,
    done: impl Fn(&serde_json::Value) -> bool,
) -> serde_json::Value {
    let until = std::time::Instant::now() + limit;
    loop {
        let row = stored(s);
        if done(&row) || std::time::Instant::now() >= until {
            return row;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_probe_the_route_answers_keeps_the_extras_the_row_holds() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    let got = crate::commands::availability::check_availability(&s, &probe(true, true))
        .await
        .expect("answered");
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    assert_eq!(got.extra_episodes, ["12.5"]);
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!(["12.5"]));
    assert!(!unread(&row), "the extras were read from hianime's listing");
}

#[tokio::test]
async fn a_probe_the_route_answers_with_nothing_to_keep_records_its_extras_unread() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    crate::commands::availability::check_availability(&s, &probe(true, false))
        .await
        .expect("answered");
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(row["episode_count"], 26);
    assert_eq!(extras_of(&row), json!([]));
    assert!(unread(&row), "no listing named the show's extras");
}

#[tokio::test]
async fn a_play_the_route_serves_keeps_the_extras_the_row_holds() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    crate::commands::play::play(&s, &play_args())
        .await
        .expect("the regular episode plays with hianime gone");
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!(["12.5"]));
}

#[tokio::test]
async fn a_hand_off_the_route_serves_keeps_the_extras_the_row_holds() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    let args = play_args();
    let asked = crate::history::guard::Asked::now(&s.history_path, args.kitsu_id.as_deref());
    let (launch, _) = crate::commands::play_handoff::resolve_launch_args(&s, &args, asked)
        .await
        .expect("the regular episode hands off with hianime gone");
    assert_eq!(launch.stream_url, format!("{}/ep/master.m3u8", hosts.uri()));
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!(["12.5"]));
}

#[cfg(unix)]
#[tokio::test]
async fn a_download_the_route_serves_keeps_the_extras_the_row_holds() {
    use std::os::unix::fs::PermissionsExt;
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    let bin = tempfile::tempdir().expect("bin");
    let dest = tempfile::tempdir().expect("dest");
    // A yt-dlp that writes the file it was told to.
    let tool = bin.path().join("yt-dlp");
    std::fs::write(
        &tool,
        "#!/bin/sh\nprev=\"\"\nfor a in \"$@\"; do if [ \"$prev\" = \"-o\" ]; then printf video > \"$a\"; fi; prev=\"$a\"; done\nexit 0\n",
    )
    .expect("write tool");
    let mut perms = std::fs::metadata(&tool).expect("meta").permissions();
    perms.set_mode(0o755);
    std::fs::set_permissions(&tool, perms).expect("chmod");
    let args: crate::commands::download::DownloadArgs = serde_json::from_value(json!({
        "title": "Cowboy Bebop",
        "episode": "1",
        "mode": "sub",
        "kitsu_id": "1",
        "episode_count": 26,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    crate::commands::download::download_with_tools(
        &s,
        &args,
        &bin.path().display().to_string(),
        |_| {},
    )
    .await
    .expect("the regular episode downloads with hianime gone");
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!(["12.5"]));
}

#[tokio::test]
async fn an_interactive_probe_reads_the_extras_from_hianime_once_after_answering() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_with_a_recap()).await;
    let got = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    let row = row_comes_to(&s, std::time::Duration::from_secs(5), |r| !unread(r)).await;
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!(["12.5"]));
    assert!(!unread(&row));
    // Read once: the next interactive probe asks hianime nothing.
    let table = s.providers.stub(ProviderId::Hianime).expect("stub");
    let searched = table.searched().len();
    let again = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    assert_eq!(again.extra_episodes, ["12.5"]);
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(table.searched().len(), searched, "hianime was asked again");
}

#[tokio::test]
async fn a_background_probe_never_asks_hianime_for_the_extras() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_with_a_recap()).await;
    crate::commands::availability_flight::check_shared(&s, probe(true, false))
        .await
        .expect("answered");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let table = s.providers.stub(ProviderId::Hianime).expect("stub");
    assert!(table.asked().is_empty(), "{:?}", table.asked());
    assert!(unread(&stored(&s)));
}

#[tokio::test]
async fn hianime_gone_records_nothing_and_the_next_page_open_asks_again() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    let got = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("the regular tiles' answer");
    assert!(got.available);
    assert_eq!(got.episode_count, Some(26));
    let table = s.providers.stub(ProviderId::Hianime).expect("stub");
    let first = row_comes_to(&s, std::time::Duration::from_secs(2), |_| {
        !table.searched().is_empty()
    })
    .await;
    assert!(!table.searched().is_empty(), "the extras were asked for");
    assert!(unread(&first), "a failed read settles nothing");
    assert_eq!(extras_of(&first), json!([]));
    let asked = table.searched().len();
    crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let _ = row_comes_to(&s, std::time::Duration::from_secs(2), |_| {
        table.searched().len() > asked
    })
    .await;
    assert!(table.searched().len() > asked, "the next open asks again");
    assert!(unread(&stored(&s)));
}

#[tokio::test]
async fn hianime_stalling_does_not_slow_the_probe() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::new().stalling()).await;
    // Placement first, so the timing below is the probe's alone.
    let _ = route_for(&s, Some("1"), ScrapePriority::Interactive, None).await;
    let started = std::time::Instant::now();
    let got = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        crate::commands::availability_flight::check_shared(&s, probe(false, false)),
    )
    .await
    .expect("the probe answers without waiting on hianime")
    .expect("answered");
    assert!(got.available);
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    assert!(
        started.elapsed() < std::time::Duration::from_secs(3),
        "{:?}",
        started.elapsed()
    );
}

#[tokio::test]
async fn a_replay_the_route_served_with_no_row_standing_records_its_extras_unread() {
    // A cached resolution replayed after its availability row expired
    // writes the row afresh: from the direct route, it says nothing of
    // the show's extras.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    let at_start = crate::commands::availability::RowAtStart::read(&s, Some("1"), "sub").await;
    crate::commands::availability::stamp_after_cache_hit(
        &s,
        Some("1"),
        "sub",
        &at_start,
        ProviderId::Megaplay,
        &[],
        None,
    )
    .await;
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(extras_of(&row), json!([]));
    assert!(unread(&row), "a replay of the route read no extras");
}

#[tokio::test]
async fn the_extras_read_is_no_new_proof_the_show_is_carried() {
    // The read re-saves the standing row's verdict with its extras; a
    // negative or a play's stamp out meanwhile must not take it for a
    // positive written since they set out, and the row keeps its window.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_with_a_recap()).await;
    crate::commands::availability::check_availability(&s, &probe(true, false))
        .await
        .expect("answered");
    let key = cache_key("1", "sub");
    let positives = s.availability_refreshes.positives(&key);
    let window = crate::cache::meta_cache_row(&s.cache_pool, &key)
        .expect("read")
        .expect("row")
        .ttl_seconds;
    crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let row = row_comes_to(&s, std::time::Duration::from_secs(5), |r| !unread(r)).await;
    assert_eq!(extras_of(&row), json!(["12.5"]));
    assert_eq!(s.availability_refreshes.positives(&key), positives);
    let after = crate::cache::meta_cache_row(&s.cache_pool, &key)
        .expect("read")
        .expect("row")
        .ttl_seconds;
    assert_eq!(after, window, "the row keeps its window");
}

#[tokio::test]
async fn a_hianime_refusing_is_not_asked_for_the_extras() {
    // An open breaker means hianime is failing: the read would add to
    // the failures the route's fallback goes through, and answer
    // nothing. The next open past the breaker asks.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_with_a_recap()).await;
    let gate = s.providers.gate(ProviderId::Hianime);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    assert!(gate.is_refusing());
    crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    let table = s.providers.stub(ProviderId::Hianime).expect("stub");
    assert!(table.asked().is_empty(), "{:?}", table.asked());
    assert!(unread(&stored(&s)));
}

#[tokio::test]
async fn the_answer_says_the_extras_cannot_play_while_hianime_refuses_and_keeps_them() {
    // An extra plays only through hianime. While its breaker refuses,
    // the answer tells the page the extras would fail; they stay in the
    // answer and in the row, and the next answer past the breaker plays
    // them again.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    let gate = s.providers.gate(ProviderId::Hianime);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    let refused = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let wire = serde_json::to_value(&refused).expect("json");
    assert_eq!(wire["extras_unreachable"], true, "{wire}");
    assert_eq!(wire["extra_episodes"], json!(["12.5"]));
    let row = stored(&s);
    assert_eq!(extras_of(&row), json!(["12.5"]), "nothing saved is deleted");
    assert!(
        row.get("extras_unreachable").is_none(),
        "never stored: {row}"
    );
    gate.record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    let back = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let wire = serde_json::to_value(&back).expect("json");
    assert!(wire.get("extras_unreachable").is_none(), "{wire}");
    assert_eq!(wire["extra_episodes"], json!(["12.5"]));
}

#[tokio::test]
async fn an_answer_with_no_extras_says_nothing_of_hianime() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    let gate = s.providers.gate(ProviderId::Hianime);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    let got = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let wire = serde_json::to_value(&got).expect("json");
    assert!(wire.get("extras_unreachable").is_none(), "{wire}");
}

/// hianime listing Cowboy Bebop with no extras.
fn hianime_without_extras() -> TableProvider {
    let mut table = TableProvider::new()
        .search_default(vec![BrowseHit {
            slug: "cowboy-bebop-27".into(),
            title: "Cowboy Bebop".into(),
            kind: None,
            jname: None,
        }])
        .listing(27, crate::scraper::table_provider::listing_of(27, 26));
    for n in 1..=26u64 {
        table = table.mode(27_000 + n, "sub", true);
    }
    table
}

/// Ask twice from the page: the second check must not ask hianime
/// again once the first settled the extras.
async fn settles_and_asks_once(s: &AppState, s_arc: &Arc<AppState>) {
    crate::commands::availability_flight::check_shared(s_arc, probe(false, false))
        .await
        .expect("answered");
    let row = row_comes_to(s, std::time::Duration::from_secs(5), |r| !unread(r)).await;
    assert!(!unread(&row), "read, no extras: {row}");
    assert_eq!(extras_of(&row), json!([]));
    let table = s.providers.stub(ProviderId::Hianime).expect("stub");
    let asked = table.searched().len();
    crate::commands::availability_flight::check_shared(s_arc, probe(false, false))
        .await
        .expect("answered");
    tokio::time::sleep(std::time::Duration::from_millis(200)).await;
    assert_eq!(table.searched().len(), asked, "hianime was asked again");
}

#[tokio::test]
async fn a_listing_with_no_extras_settles_them_as_none() {
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_without_extras()).await;
    settles_and_asks_once(&s, &s).await;
}

#[tokio::test]
async fn hianime_not_carrying_the_show_settles_its_extras_as_none() {
    // hianime answered: it has no such show, so it has no extras for
    // it. That is a reading, unlike a hianime that could not be asked.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::new()).await;
    settles_and_asks_once(&s, &s).await;
}

#[tokio::test]
async fn the_extras_stay_hidden_past_the_cooldown_until_hianime_answers() {
    // Past its cooldown the breaker refuses nobody, but nothing has
    // answered: with the direct route serving every regular episode,
    // nothing on the show's pages need ask hianime again, and a hianime
    // gone for good would show its extras again a minute after it
    // tripped. They stay hidden until hianime answers.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row(&s);
    let gate = s.providers.gate(ProviderId::Hianime);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    tokio::time::pause();
    tokio::time::advance(
        crate::scraper::gate::BREAKER_COOLDOWN + std::time::Duration::from_millis(1),
    )
    .await;
    // The clock runs again, so a walk the check might make waits on
    // real time, not on a paused clock's auto-advance.
    tokio::time::resume();
    assert!(!gate.is_refusing(), "half-open: the clock refuses nobody");
    let got = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let wire = serde_json::to_value(&got).expect("json");
    assert_eq!(wire["extras_unreachable"], true, "{wire}");
    gate.record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    let got = crate::commands::availability_flight::check_shared(&s, probe(false, false))
        .await
        .expect("answered");
    let wire = serde_json::to_value(&got).expect("json");
    assert!(wire.get("extras_unreachable").is_none(), "{wire}");
}

/// `GET /api/extras` through the API router.
async fn extras_reach(s: &Arc<AppState>) -> serde_json::Value {
    use http_body_util::BodyExt as _;
    use tower::ServiceExt as _;
    let response = crate::api::test_router(Arc::clone(s))
        .oneshot(
            axum::http::Request::builder()
                .uri("/api/extras")
                .body(axum::body::Body::empty())
                .expect("req"),
        )
        .await
        .expect("oneshot");
    assert_eq!(response.status(), axum::http::StatusCode::OK);
    let bytes = response
        .into_body()
        .collect()
        .await
        .expect("body")
        .to_bytes();
    serde_json::from_slice(&bytes).expect("json")
}

#[tokio::test]
async fn the_app_asks_whether_extras_can_play_whatever_a_show_holds() {
    // A Continue card resumes from history, not from a show's row: it
    // asks once whether extras can play at all, and the answer is the
    // one the rows' answers carry, for every show.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    assert_eq!(extras_reach(&s).await, json!({ "unreachable": false }));
    let gate = s.providers.gate(ProviderId::Hianime);
    for _ in 0..crate::scraper::gate::FAILURE_THRESHOLD {
        gate.record(
            crate::scraper::gate::ScrapeOutcome::Failure,
            tokio::time::Instant::now(),
        );
    }
    assert_eq!(extras_reach(&s).await, json!({ "unreachable": true }));
    gate.record(
        crate::scraper::gate::ScrapeOutcome::Success,
        tokio::time::Instant::now(),
    );
    assert_eq!(extras_reach(&s).await, json!({ "unreachable": false }));
}

/// hianime listing Cowboy Bebop twice, the second copy uncensored.
fn hianime_with_two_copies() -> TableProvider {
    let hit = |slug: &str, title: &str| BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let mut table = TableProvider::new()
        .search_default(vec![
            hit("cowboy-bebop-27", "Cowboy Bebop"),
            hit("cowboy-bebop-28", "Cowboy Bebop (Uncensored)"),
        ])
        .listing(27, crate::scraper::table_provider::listing_of(27, 26))
        .listing(28, crate::scraper::table_provider::listing_of(28, 26))
        .year(27, Some(1998))
        .year(28, Some(1998));
    for n in 1..=26u64 {
        table = table
            .mode(27_000 + n, "sub", true)
            .mode(28_000 + n, "sub", true);
    }
    table
}

/// The row an earlier hianime probe wrote for a show listed twice.
fn seed_hianime_row_with_versions(s: &AppState) {
    let row: crate::commands::availability::AvailabilityResponse = serde_json::from_value(json!({
        "available": true,
        "episode_count": 26,
        "extra_episodes": [],
        "episode_count_approximate": false,
        "provider": "hianime",
        "versions": [
            { "kind": "standard", "show_key": "hianime:cowboy-bebop-27", "has_mode": true },
            { "kind": "uncensored", "show_key": "hianime:cowboy-bebop-28", "has_mode": true }
        ],
    }))
    .expect("row");
    crate::commands::availability::write_cache_full(s, "1", "sub", Some("finished"), &row);
}

#[tokio::test]
async fn a_probe_the_route_answers_keeps_the_versions_the_row_holds() {
    // The route plays an entry's one copy and names no versions: its
    // answer is no evidence that hianime lists none.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    seed_hianime_row_with_versions(&s);
    let got = crate::commands::availability::check_availability(&s, &probe(true, true))
        .await
        .expect("answered");
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    let row = stored(&s);
    assert_eq!(row["provider"], "megaplay");
    assert_eq!(
        row["versions"].as_array().map(Vec::len),
        Some(2),
        "the versions stand: {row}"
    );
}

#[tokio::test]
async fn the_extras_read_names_the_versions_hianime_lists() {
    // First seen with the route on, the row names no versions; the
    // read of hianime's listing names them, as it names the extras.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, hianime_with_two_copies()).await;
    // As the detail page asks: with the show's year and format, which
    // tell hianime's two copies of one show from two shows.
    let mut args = probe(false, false);
    args.year = Some(1998);
    args.subtype = Some("TV".into());
    crate::commands::availability_flight::check_shared(&s, args)
        .await
        .expect("answered");
    let row = row_comes_to(&s, std::time::Duration::from_secs(5), |r| !unread(r)).await;
    assert_eq!(
        row["versions"].as_array().map(Vec::len),
        Some(2),
        "the versions hianime lists: {row}"
    );
}

#[tokio::test]
async fn a_play_naming_a_version_walks_hianime() {
    // A version is one of hianime's copies; the route plays the
    // entry's one copy and cannot honour it.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    let s = bebop_on_the_hosts(&kitsu, &hosts, TableProvider::unreachable()).await;
    let mut args = play_args();
    args.version = Some(crate::commands::play_native_versions::VersionKind::Uncensored);
    let asked = crate::history::guard::Asked::now(&s.history_path, args.kitsu_id.as_deref());
    let got = crate::commands::play_handoff::resolve_launch_args(&s, &args, asked).await;
    assert!(got.is_err(), "hianime, unreachable, was the only one asked");
    assert_eq!(counts::read(&s).direct, 0);
}

#[tokio::test]
async fn a_missing_first_episode_on_the_hosts_does_not_settle_the_show_absent() {
    // Placement confirmed the last episode in sub; the hosts lacking
    // episode 1 says nothing of the show's audio, and the probe asks
    // hianime rather than record the show as not carried.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(&hosts, 1, 26, true).await;
    hosts_page(&hosts, 1, 1, false).await;
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::new(
            hianime_with_a_recap().answering_as(ProviderId::Hianime),
        ));
    let got = crate::commands::availability::check_availability(&s, &probe(true, false))
        .await
        .expect("answered");
    assert!(got.available, "{got:?}");
    assert_eq!(got.provider, Some(ProviderId::Hianime));
}

#[tokio::test]
async fn a_dub_the_hosts_lack_beside_a_sub_they_carry_settles_the_show_without_it() {
    // Episode 1 plays in sub on the hosts and not in dub: the episode
    // is there, so the dub's absence is the hosts' answer, and it is
    // kept, as before, without asking hianime.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(&hosts, 1, 26, true).await;
    hosts_page(&hosts, 1, 1, true).await;
    for host in ["megaplay", "zokoanime"] {
        Mock::given(method("GET"))
            .and(path(format!("/{host}/stream/mal/1/1/dub")))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(if host == "megaplay" {
                    CARD
                } else {
                    ZOKO_CARD
                }),
            )
            .mount(&hosts)
            .await;
    }
    let table = Arc::new(TableProvider::unreachable().answering_as(ProviderId::Hianime));
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::clone(&table));
    let mut args = probe(true, false);
    args.mode = "dub".into();
    let got = crate::commands::availability::check_availability(&s, &args)
        .await
        .expect("answered");
    assert!(!got.available, "{got:?}");
    assert_eq!(got.unsettled, None, "settled: {got:?}");
    assert_eq!(got.provider, Some(ProviderId::Megaplay));
    assert!(table.asked().is_empty(), "hianime was not asked");
}

#[tokio::test]
async fn the_hosts_refusing_the_other_audio_read_are_heard_as_refusing() {
    // The read that tells a lacking episode from a lacking audio is the
    // route's own request: a rate limit there is the hosts refusing,
    // heard by the route's gate as any walk's is, not an answer.
    let kitsu = MockServer::start().await;
    let hosts = MockServer::start().await;
    bebop(&kitsu).await;
    let mut s = state(&kitsu.uri(), &hosts.uri(), true);
    anilist_records(&s, 1, &[]);
    aired(&s, "1", 26);
    hosts_page(&hosts, 1, 26, true).await;
    for host in ["megaplay", "zokoanime"] {
        Mock::given(method("GET"))
            .and(path(format!("/{host}/stream/mal/1/1/dub")))
            .respond_with(
                ResponseTemplate::new(200).set_body_string(if host == "megaplay" {
                    CARD
                } else {
                    ZOKO_CARD
                }),
            )
            .mount(&hosts)
            .await;
    }
    Mock::given(method("GET"))
        .and(path("/megaplay/stream/mal/1/1/sub"))
        .respond_with(ResponseTemplate::new(429).insert_header("Retry-After", "30"))
        .mount(&hosts)
        .await;
    Arc::get_mut(&mut s)
        .expect("sole")
        .providers
        .set_stub(Arc::new(
            TableProvider::unreachable().answering_as(ProviderId::Hianime),
        ));
    // Placement first, so the gate's state below is the probe's.
    let _ = route_for(&s, Some("1"), ScrapePriority::Background, None).await;
    let mut args = probe(true, false);
    args.mode = "dub".into();
    let _ = crate::commands::availability::check_availability(&s, &args).await;
    assert!(
        s.providers.gate(ProviderId::Megaplay).is_refusing(),
        "the hosts' rate limit was heard"
    );
}
