//! A client that knows its show by id: the walks take the show it names
//! as the pick and search no title — the resolve, and the pick walk the
//! probes and the range download's start share. Cases F1M1-1, F1M1-3,
//! F1M1-6 and F1M1-17 of `.handoff/dr/cases.md`, against a table.

use super::*;
use crate::scraper::provider::{BrowseHit, EpisodeRef};
use crate::scraper::table_provider::{Asked, TableProvider};

const MASTER: &str = "https://cdn.example/id/master.m3u8";

fn hit() -> BrowseHit {
    BrowseHit {
        slug: "4242".into(),
        title: "Known By Id".into(),
        kind: None,
        jname: None,
    }
}

fn listing() -> Vec<EpisodeRef> {
    (1..=3)
        .map(|n| EpisodeRef {
            id: 9_000 + u64::from(n),
            number: n,
            number2: None,
            former_tag: None,
            title: None,
        })
        .collect()
}

fn known() -> TableProvider {
    TableProvider::new()
        .identifying(hit(), listing())
        .stream(9_002, "sub", MASTER)
        .mode(9_001, "sub", true)
}

async fn resolve(
    provider: &TableProvider,
    episode: &str,
) -> std::result::Result<NativeResolved, NativeError> {
    resolve_native(
        provider,
        NativeResolveRequest {
            title: "Some Title",
            alt_titles: &["Another Title".to_string()],
            episode,
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(3),
            year: Some(2001),
            subtype: Some("TV"),
            version: None,
            stamps_beside: None,
            tail: None,
            heard: None,
        },
        &mut |_| {},
    )
    .await
}

fn searched(provider: &TableProvider) -> bool {
    provider
        .asked()
        .iter()
        .any(|a| matches!(a, Asked::Search(_)))
}

#[tokio::test]
async fn a_show_known_by_id_resolves_its_episode_without_a_search() {
    let provider = known();
    let resolved = resolve(&provider, "2").await.expect("resolved");
    assert_eq!(resolved.master_url, MASTER);
    assert_eq!(
        resolved.slug,
        crate::scraper::provider::ShowKey::new(provider.id(), "4242").to_string()
    );
    assert_eq!(resolved.title, "Known By Id");
    assert_eq!(resolved.episode_cap, Some(3));
    assert_eq!(resolved.resolved_slot, 2);
    assert!(!searched(&provider), "{:?}", provider.asked());
}

#[tokio::test]
async fn an_episode_a_show_known_by_id_does_not_list_is_the_episodes_absence() {
    // F1M1-17 — a fractional request — and an episode past the listing:
    // the show is there, the episode is not, and nothing is the clean
    // miss that would persist the show's absence.
    let provider = known();
    for episode in ["7.5", "4"] {
        let ne = resolve(&provider, episode).await.expect_err("not listed");
        assert!(
            matches!(ne.error, AniError::EpisodeUnavailable),
            "{episode}: {:?}",
            ne.error
        );
        assert!(!ne.clean_miss, "{episode}");
    }
    assert!(!searched(&provider));
}

#[tokio::test]
async fn an_episode_its_hosts_do_not_serve_is_the_episodes_absence() {
    // F1M1-3: listed, and the chain answers not-found.
    let provider = known();
    let ne = resolve(&provider, "1").await.expect_err("not served");
    assert!(
        matches!(ne.error, AniError::EpisodeUnavailable),
        "{:?}",
        ne.error
    );
    assert!(!ne.clean_miss);
}

#[tokio::test]
async fn the_pick_walk_takes_the_show_known_by_id_without_a_search() {
    // F1M1-6: what the probe and the range download start from.
    let provider = known();
    let picked = super::super::play_native_walk::pick_native_walk(
        &provider,
        "Some Title",
        &[],
        Some(3),
        Some(2001),
        Some("TV"),
        None,
    )
    .await
    .expect("picked");
    assert_eq!(picked.hit, hit());
    assert_eq!(picked.episodes, listing());
    assert!(!searched(&provider));
}

#[tokio::test]
async fn a_provider_found_by_title_still_searches() {
    // The default answers no show by id: every walk searches as before.
    let provider = TableProvider::new();
    assert!(provider.identified().is_none());
    let ne = resolve(&provider, "1").await.expect_err("nothing found");
    assert!(ne.clean_miss);
    assert!(searched(&provider));
}

#[tokio::test]
async fn a_block_on_the_chain_ends_the_walk_as_the_block() {
    // The Stop branch: a provider refusal is the provider's, as on the
    // title path, never the episode's absence.
    let provider = TableProvider::new()
        .identifying(hit(), listing())
        .stream_from(
            9_002,
            "sub",
            crate::scraper::table_provider::Answer::fails(|| AniError::Upstream { status: 403 }),
        );
    let ne = resolve(&provider, "2").await.expect_err("blocked");
    assert!(ne.error.is_provider_block(), "{:?}", ne.error);
    assert!(!ne.clean_miss);
}

#[tokio::test]
async fn a_chain_that_did_not_answer_is_transient_and_stamped_with_its_attempt() {
    // The Transient branch: the hosts not answering is weather the
    // walk fails over on, stamped with the attempt that met it.
    let at = tokio::time::Instant::now();
    let provider = TableProvider::new()
        .identifying(hit(), listing())
        .stamped(at)
        .stream_from(
            9_002,
            "sub",
            crate::scraper::table_provider::Answer::fails(|| AniError::Network),
        );
    let ne = resolve(&provider, "2").await.expect_err("unreachable");
    assert!(
        crate::commands::providers::fails_over(&ne.error),
        "{:?}",
        ne.error
    );
    assert!(!matches!(ne.error, AniError::EpisodeUnavailable));
    assert!(!ne.clean_miss);
    assert_eq!(ne.failed_at, Some(at));
}

/// A tail source that counts how often it is read.
#[derive(Debug, Default)]
struct CountedTail(std::sync::atomic::AtomicUsize);

#[async_trait::async_trait]
impl super::super::play_native_appended::TailSource for CountedTail {
    async fn tail(
        &self,
        _listing: &[EpisodeRef],
        _count: u32,
    ) -> Option<super::super::play_native_appended::EntryTail> {
        self.0.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
        None
    }
}

#[tokio::test]
async fn a_show_known_by_id_listed_past_its_count_reads_no_appended_extras() {
    // A listing the direct route serves is the entry's own episodes,
    // however many there are past Kitsu's count — an episode aired
    // since, an extra its entry numbers after its last: no
    // appended-extras reading applies to them, on the pick walk or the
    // resolve.
    let rows: Vec<EpisodeRef> = (1..=14)
        .map(|n| EpisodeRef {
            id: 9_000 + u64::from(n),
            number: n,
            number2: None,
            former_tag: None,
            title: None,
        })
        .collect();
    let provider = TableProvider::new()
        .identifying(hit(), rows.clone())
        .stream(9_013, "sub", MASTER);
    let tail = CountedTail::default();
    let picked = super::super::play_native_walk::pick_native_walk(
        &provider,
        "Some Title",
        &[],
        Some(12),
        None,
        None,
        Some(&tail),
    )
    .await
    .expect("picked");
    assert_eq!(picked.episodes, rows);
    let resolved = resolve_native(
        &provider,
        NativeResolveRequest {
            title: "Some Title",
            alt_titles: &[],
            episode: "13",
            mode: "sub",
            quality: "best",
            wanted: crate::scraper::track_preference::Wanted::locale("en"),
            expected_count: Some(12),
            year: None,
            subtype: None,
            version: None,
            stamps_beside: None,
            tail: Some(&tail),
            heard: None,
        },
        &mut |_| {},
    )
    .await
    .expect("resolved");
    assert_eq!(resolved.resolved_slot, 13);
    assert_eq!(tail.0.load(std::sync::atomic::Ordering::SeqCst), 0);
}
