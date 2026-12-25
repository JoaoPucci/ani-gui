//! The copy a range download keeps, in each state of the switch. With
//! it on, a range is one copy throughout: the copy named, or the
//! numbered one, and an episode that copy lacks is skipped, reported
//! as unavailable, and the range goes on. A download of that episode
//! alone falls back to the copy that has it. With it off, the released range takes such an episode
//! from the other copy, as it always has.

use std::sync::Arc;

use super::*;
use crate::api::play_routes::tests::kitsu;
use crate::app::AppState;
use crate::commands::play_native_versions::VersionKind;
use crate::offer::mode::decided;
use crate::offer::testing::state_providing;
use crate::provider_set::ProviderSet;
use crate::scraper::provider::BrowseHit;
use crate::scraper::table_provider::{listing_of, Answer, TableProvider};
use crate::scratch::Scratch;
use crate::sources::by_number::testing::StoodIn;
use crate::sources::registry::{self, ORDER};
use crate::sources::Addressing;

/// The stream of `episode` of the copy `copy`.
fn url(copy: VersionKind, episode: u32) -> String {
    format!(
        "https://cdn.invalid/{}/{episode}/master.m3u8",
        copy.as_str()
    )
}

/// A state with the switch `on` or off whose listing source lists show
/// 1 twice, the plain copy and the uncensored one, two episodes each:
/// every episode streams, except episode 2 of the copy `lacks`. The
/// sources asked by number hold nothing, and AniList records no media
/// for MyAnimeList's entry 1.
fn two_copies(
    kitsu: &wiremock::MockServer,
    on: bool,
    lacks: VersionKind,
) -> Scratch<Arc<AppState>> {
    two_copies_lacking(kitsu, on, (lacks, 2))
}

/// [`two_copies`], the copy `lacks` having nothing for `lacking`.
fn two_copies_lacking(
    kitsu: &wiremock::MockServer,
    on: bool,
    lacking: (VersionKind, u32),
) -> Scratch<Arc<AppState>> {
    copies_lacking(kitsu, on, 2, &[lacking])
}

/// [`two_copies`], `count` episodes each, the copy of every pair in
/// `lacking` having nothing for its episode. No episode has a dub.
fn copies_lacking(
    kitsu: &wiremock::MockServer,
    on: bool,
    count: u32,
    lacking: &[(VersionKind, u32)],
) -> Scratch<Arc<AppState>> {
    let card = |slug: &str, title: &str| BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let mut table = TableProvider::new()
        .search_default(vec![
            card("show-1-1", "Show 1"),
            card("show-1-2", "Show 1 (Uncensored)"),
        ])
        .listing(1, listing_of(1, count))
        .listing(2, listing_of(2, count))
        .year(1, Some(1998))
        .year(2, Some(1998));
    for (listing, copy) in [(1, VersionKind::Standard), (2, VersionKind::Uncensored)] {
        for episode in 1..=count {
            let id = listing * 1000 + u64::from(episode);
            table = table
                .stream_from(id, "dub", Answer::fails(|| AniError::NoResults))
                .mode(id, "dub", false);
            table = if lacking.contains(&(copy, episode)) {
                table
                    .stream_from(id, "sub", Answer::fails(|| AniError::NoResults))
                    .mode(id, "sub", false)
            } else {
                table
                    .stream(id, "sub", &url(copy, episode))
                    .mode(id, "sub", true)
            };
        }
    }
    let walk = registry::legacy_walk();
    let table = Arc::new(table.answering_as(walk[0]));
    let mut providers = ProviderSet::listing(walk).with_stub(table);
    for id in ORDER
        .iter()
        .filter(|id| id.descriptor().addressing == Addressing::ByTrackerNumber)
    {
        providers = providers.with_site(*id, Arc::new(StoodIn::holding(1, [])));
    }
    let state = state_providing(&kitsu.uri(), decided(on), providers);
    // AniList's answer for the entry, kept, so reading where the show
    // is filed asks nothing past the stubs.
    crate::cache::meta_cache_put(
        &state.cache_pool,
        &format!("{}1", crate::cache::families::ANILIST_MEDIA_RECORDING_MAL),
        "",
        3600,
    )
    .expect("seed AniList's media for the entry");
    state
}

/// What a range download of episodes 1 and 2 naming `version` came to
/// in the state `state`, the switch `on` or off: its outcome, the
/// streams the tool was handed, and the progress lines.
async fn range(
    state: &Arc<AppState>,
    on: bool,
    version: Option<VersionKind>,
) -> (Result<DownloadResponse>, String, Vec<String>) {
    episodes(state, on, version, "1-2").await
}

/// [`range`], of the episodes `episode` names: a range, or one.
async fn episodes(
    state: &Arc<AppState>,
    on: bool,
    version: Option<VersionKind>,
    episode: &str,
) -> (Result<DownloadResponse>, String, Vec<String>) {
    episodes_in(state, on, version, episode, ("sub", 2)).await
}

/// [`episodes`], in the audio `mode`, of a show of `count` episodes.
async fn episodes_in(
    state: &Arc<AppState>,
    on: bool,
    version: Option<VersionKind>,
    episode: &str,
    (mode, count): (&str, u32),
) -> (Result<DownloadResponse>, String, Vec<String>) {
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let log = bin.path().join("calls.log");
    super::tests::stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": episode, "mode": mode, "kitsu_id": "1", "locale": "",
        "episode_count": count, "year": 1998, "subtype": "TV", "version": version,
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let mut progress: Vec<String> = Vec::new();
    let outcome = if on {
        let flags = futures_util::FutureExt::now_or_never(crate::offer::mode::of(state));
        let crate::offer::Mode::Sources(sources) = flags.expect("settled") else {
            panic!("the switch is off");
        };
        download_with_tools(state, sources, &args, &path_env, |p| progress.push(p.line)).await
    } else {
        crate::commands::download::download_with_tools(state, &args, &path_env, |p| {
            progress.push(p.line);
        })
        .await
    };
    let calls = std::fs::read_to_string(&log).unwrap_or_default();
    (outcome, calls, progress)
}

#[tokio::test]
async fn with_the_switch_on_a_range_in_the_numbered_copy_skips_an_episode_that_copy_lacks() {
    let kitsu = kitsu().await;
    let state = two_copies(&kitsu, true, VersionKind::Standard);
    let (outcome, calls, progress) = range(&state, true, None).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert!(
        progress.contains(&"status.download.unavailable 2".to_string()),
        "{progress:?}"
    );
    assert!(calls.contains(&url(VersionKind::Standard, 1)), "{calls}");
    // Episode 2 is not taken from the uncensored copy that has it.
    assert!(!calls.contains(&url(VersionKind::Uncensored, 2)), "{calls}");
    assert!(
        progress.iter().any(|l| l == "Playing episode 2"),
        "{progress:?}"
    );
}

#[tokio::test]
async fn with_the_switch_on_a_range_in_the_named_copy_skips_an_episode_that_copy_lacks() {
    let kitsu = kitsu().await;
    let state = two_copies(&kitsu, true, VersionKind::Uncensored);
    let (outcome, calls, progress) = range(&state, true, Some(VersionKind::Uncensored)).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert!(
        progress.contains(&"status.download.unavailable 2".to_string()),
        "{progress:?}"
    );
    assert!(calls.contains(&url(VersionKind::Uncensored, 1)), "{calls}");
    // Episode 2 is not taken from the plain copy that has it.
    assert!(!calls.contains(&url(VersionKind::Standard, 2)), "{calls}");
    assert!(
        progress.iter().any(|l| l == "Playing episode 2"),
        "{progress:?}"
    );
}

#[tokio::test]
async fn with_the_switch_on_a_range_its_copy_holds_downloads_whole_in_that_copy() {
    let kitsu = kitsu().await;
    for (version, lacks, copy) in [
        (None, VersionKind::Uncensored, VersionKind::Standard),
        (
            Some(VersionKind::Uncensored),
            VersionKind::Standard,
            VersionKind::Uncensored,
        ),
    ] {
        let state = two_copies(&kitsu, true, lacks);
        let (outcome, calls, _) = range(&state, true, version).await;
        assert!(outcome.is_ok(), "{version:?}: {outcome:?}");
        for episode in [1, 2] {
            assert!(calls.contains(&url(copy, episode)), "{version:?}: {calls}");
        }
    }
}

#[tokio::test]
async fn with_the_switch_off_a_range_takes_an_episode_its_copy_lacks_from_the_other() {
    let kitsu = kitsu().await;
    for (version, lacks, first, second) in [
        // The released range plays the uncensored copy when none is
        // named.
        (
            None,
            VersionKind::Uncensored,
            VersionKind::Uncensored,
            VersionKind::Standard,
        ),
        (
            Some(VersionKind::Uncensored),
            VersionKind::Uncensored,
            VersionKind::Uncensored,
            VersionKind::Standard,
        ),
        (
            Some(VersionKind::Standard),
            VersionKind::Standard,
            VersionKind::Standard,
            VersionKind::Uncensored,
        ),
    ] {
        let state = two_copies(&kitsu, false, lacks);
        let (outcome, calls, _) = range(&state, false, version).await;
        assert!(outcome.is_ok(), "{version:?}: {outcome:?}");
        assert!(calls.contains(&url(first, 1)), "{version:?}: {calls}");
        assert!(calls.contains(&url(second, 2)), "{version:?}: {calls}");
    }
}

#[tokio::test]
async fn with_the_switch_on_a_range_whose_numbered_copy_lacks_its_first_episode_downloads_the_rest_in_it(
) {
    let kitsu = kitsu().await;
    let state = two_copies_lacking(&kitsu, true, (VersionKind::Standard, 1));
    let (outcome, calls, progress) = range(&state, true, None).await;
    assert!(outcome.is_ok(), "{outcome:?}");
    assert!(
        progress.contains(&"status.download.unavailable 1".to_string()),
        "{progress:?}"
    );
    // The first episode is not taken from the uncensored copy, and the
    // second comes from the numbered copy the range keeps.
    assert!(!calls.contains(&url(VersionKind::Uncensored, 1)), "{calls}");
    assert!(calls.contains(&url(VersionKind::Standard, 2)), "{calls}");
    assert!(!calls.contains(&url(VersionKind::Uncensored, 2)), "{calls}");
}

/// A range that skips every episode it names downloads nothing, and
/// fails with the failure its skip met. Not as the episode's own
/// download would: that one, falling back from the numbered copy,
/// takes the uncensored copy that has it.
#[tokio::test]
async fn with_the_switch_on_a_range_of_only_an_episode_its_copy_lacks_fails() {
    let kitsu = kitsu().await;
    let state = two_copies(&kitsu, true, VersionKind::Standard);
    let (outcome, calls, progress) = episodes(&state, true, None, "2-2").await;
    assert!(
        matches!(outcome, Err(AniError::EpisodeUnavailable)),
        "{outcome:?}"
    );
    assert_eq!(calls, "");
    assert!(
        progress.contains(&"status.download.unavailable 2".to_string()),
        "{progress:?}"
    );
    let (alone, calls, _) = episodes(&state, true, None, "2").await;
    assert!(alone.is_ok(), "{alone:?}");
    assert!(calls.contains(&url(VersionKind::Uncensored, 2)), "{calls}");
}

/// The first episode served settles the copy, not the first the range
/// names: a range naming a copy whose first episode nothing has keeps
/// the copy its second was served in, and skips an episode that copy
/// lacks though the numbered copy has it.
#[tokio::test]
async fn with_the_switch_on_a_range_keeps_the_copy_its_first_served_episode_came_from() {
    let kitsu = kitsu().await;
    let state = copies_lacking(
        &kitsu,
        true,
        3,
        &[
            (VersionKind::Standard, 1),
            (VersionKind::Uncensored, 1),
            (VersionKind::Uncensored, 3),
        ],
    );
    let (outcome, calls, progress) = episodes_in(
        &state,
        true,
        Some(VersionKind::Uncensored),
        "1-3",
        ("sub", 3),
    )
    .await;
    assert!(outcome.is_ok(), "{outcome:?}");
    for skipped in [
        "status.download.unavailable 1",
        "status.download.unavailable 3",
    ] {
        assert!(progress.contains(&skipped.to_string()), "{progress:?}");
    }
    assert!(calls.contains(&url(VersionKind::Uncensored, 2)), "{calls}");
    // Episode 3 is not taken from the numbered copy that has it.
    assert!(!calls.contains(&url(VersionKind::Standard, 3)), "{calls}");
}

/// The listing source's dub file of each of `episodes` was found to
/// hold the sub, and is noted so: the plan passes the source over for
/// it, and the play says the episode has no dub.
fn dubs_found_to_be_the_sub(state: &Arc<AppState>, episodes: &[u32]) {
    let now = crate::sources::facts::now();
    let listing = *ORDER
        .iter()
        .find(|id| id.descriptor().addressing != Addressing::ByTrackerNumber)
        .expect("a listing source");
    for &episode in episodes {
        let spot = crate::sources::notes::Spot {
            source: listing,
            kitsu_id: "1".into(),
            audio: crate::sources::Audio::Dub,
            at: String::new(),
            episode,
        };
        crate::sources::notes::note_bad(&state.cache_pool, &spot, now);
        crate::sources::dub::kept::mark_no_dub(&state.cache_pool, &spot, true);
    }
}

/// A range that skips every episode it names fails with the failure
/// of the first it skipped. Here episode 1's dub file was found to be
/// the sub, so it has no dub, while no source has episode 2's dub at
/// all: the range fails as having no dub, as episode 1 alone does.
#[tokio::test]
async fn with_the_switch_on_a_range_that_skips_every_episode_fails_as_its_first_skip() {
    let kitsu = kitsu().await;
    let state = copies_lacking(&kitsu, true, 2, &[]);
    dubs_found_to_be_the_sub(&state, &[1]);
    let (outcome, calls, progress) = episodes_in(&state, true, None, "1-2", ("dub", 2)).await;
    assert!(
        matches!(outcome, Err(AniError::NoDub { .. })),
        "{outcome:?}"
    );
    assert_eq!(calls, "");
    for skipped in [
        "status.download.unavailable 1",
        "status.download.unavailable 2",
    ] {
        assert!(progress.contains(&skipped.to_string()), "{progress:?}");
    }
    let (alone, _, _) = episodes_in(&state, true, None, "1", ("dub", 2)).await;
    assert!(matches!(alone, Err(AniError::NoDub { .. })), "{alone:?}");
    let (second, _, _) = episodes_in(&state, true, None, "2", ("dub", 2)).await;
    assert!(
        matches!(second, Err(AniError::EpisodeUnavailable)),
        "{second:?}"
    );
}

/// The mirror of the case above: episode 1's dub no source has, and
/// episode 2's was found to be the sub. The range fails as episode 1
/// does, as unavailable, not as having no dub.
#[tokio::test]
async fn with_the_switch_on_a_range_that_skips_every_episode_fails_as_its_first_skip_not_its_last()
{
    let kitsu = kitsu().await;
    let state = copies_lacking(&kitsu, true, 2, &[]);
    dubs_found_to_be_the_sub(&state, &[2]);
    let (outcome, _, progress) = episodes_in(&state, true, None, "1-2", ("dub", 2)).await;
    assert!(
        matches!(outcome, Err(AniError::EpisodeUnavailable)),
        "{outcome:?}"
    );
    for skipped in [
        "status.download.unavailable 1",
        "status.download.unavailable 2",
    ] {
        assert!(progress.contains(&skipped.to_string()), "{progress:?}");
    }
    // Each skip as set up: episode 1 unavailable, episode 2 with no dub.
    let (first, _, _) = episodes_in(&state, true, None, "1", ("dub", 2)).await;
    assert!(
        matches!(first, Err(AniError::EpisodeUnavailable)),
        "{first:?}"
    );
    let (second, _, _) = episodes_in(&state, true, None, "2", ("dub", 2)).await;
    assert!(matches!(second, Err(AniError::NoDub { .. })), "{second:?}");
}
