//! A range download that meets an episode whose only source is down,
//! in each state of the switch. With it on, the range ends at that
//! episode, not playable now, and asks nothing past it; what it
//! downloaded before stays. With it off the released range has no
//! health of the sources to read: it ends at the first episode whose
//! request fails on the provider that served the range's first, as the
//! script's own loop did.
//!
//! Unix-only, like every case that stages a stub tool as a shell
//! script.

use super::*;
use crate::api::play_routes::tests::{kitsu_counted, seated, seated_with, Holding, Seated};
use crate::scraper::table_provider::Answer;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::registry::{SourceId, ORDER};
use crate::sources::Addressing;

/// The two sources asked by number, in their order.
fn by_number() -> [SourceId; 2] {
    let ids: Vec<SourceId> = ORDER
        .iter()
        .copied()
        .filter(|id| id.descriptor().addressing == Addressing::ByTrackerNumber)
        .collect();
    [ids[0], ids[1]]
}

/// What a download of episodes 5 to 8 of show 1 in `seated` came to,
/// in the mode `on` names: its outcome, the tool's calls, the progress
/// lines, and the chosen folder, kept for the files it holds.
async fn five_to_eight(
    seated: &Seated,
    on: bool,
) -> (
    Result<DownloadResponse>,
    String,
    Vec<String>,
    tempfile::TempDir,
) {
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let log = bin.path().join("calls.log");
    super::tests::stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "5-8", "mode": "sub", "kitsu_id": "1", "locale": "",
        "episode_count": 8, "year": 1998, "subtype": "TV",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let path_env = bin.path().display().to_string();
    let mut progress: Vec<String> = Vec::new();
    let state = &seated.state;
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
    (outcome, calls, progress, dest)
}

/// The episode files under the chosen folder `dest`, by name.
fn files(dest: &Path) -> Vec<String> {
    let mut names: Vec<String> = walk(dest)
        .into_iter()
        .filter_map(|p| p.file_name().map(|n| n.to_string_lossy().into_owned()))
        .filter(|n| n.contains("Episode"))
        .collect();
    names.sort();
    names
}

fn walk(dir: &Path) -> Vec<std::path::PathBuf> {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .flat_map(|e| {
                    let p = e.path();
                    if p.is_dir() {
                        walk(&p)
                    } else {
                        vec![p]
                    }
                })
                .collect()
        })
        .unwrap_or_default()
}

/// The first source asked by number holds episodes 5, 7 and 8 of the
/// show; the second holds episode 6 alone, and is down. Nothing else
/// holds any of them.
#[tokio::test]
async fn with_the_switch_on_a_range_ends_at_an_episode_whose_only_source_is_down() {
    let kitsu = kitsu_counted(&serde_json::json!({ "en_jp": "Show 1" }), 8).await;
    let holding = Holding {
        sites: [vec![5, 7, 8], vec![6]],
        listing: Vec::new(),
    };
    let seated = seated(&kitsu, true, &holding);
    let [_, sixth] = by_number();
    health::record(
        &seated.state.cache_pool,
        sixth,
        Outcome::Failed(Failure::AtOnce),
        crate::sources::facts::now(),
    );
    let (outcome, calls, progress, dest) = five_to_eight(&seated, true).await;
    let error = outcome.expect_err("episode 6 cannot be played now");
    assert!(matches!(error, AniError::NotPlayableNow), "{error:?}");
    assert_eq!(error.key(), "error.play.not_playable_now");
    // Episode 5 alone was transferred, and its file stays.
    assert_eq!(calls.lines().count(), 1, "one transfer: {calls}");
    assert!(
        calls.contains("https://cdn.invalid/1/5/master.m3u8"),
        "{calls}"
    );
    assert_eq!(files(dest.path()), ["Show 1 Episode 5.mp4"]);
    assert!(dest
        .path()
        .join("Show 1")
        .join("Show 1 Episode 5.mp4")
        .exists());
    // The range stopped at episode 6: it skipped nothing and said
    // nothing of 7 or 8.
    assert!(
        progress.iter().any(|l| l == "Playing episode 6"),
        "{progress:?}"
    );
    for later in ["Playing episode 7", "Playing episode 8"] {
        assert!(!progress.iter().any(|l| l == later), "{progress:?}");
    }
    assert!(
        !progress.iter().any(|l| l.starts_with(super::UNAVAILABLE)),
        "{progress:?}"
    );
    // The source that is down was asked nothing, and no source asked
    // by number was asked for episode 7 or 8 (the listing source holds
    // nothing here).
    assert_eq!(seated.sites[1].asked(), []);
    for site in &seated.sites {
        let asked = site.asked();
        assert!(!asked.iter().any(|(_, episode)| *episode >= 7), "{asked:?}");
    }
}

/// The listing source lists the show's eight episodes and serves each,
/// but the request for episode 6's stream fails with a server error.
/// The sources asked by number hold them all, and every source,
/// the listing source among them, is down.
#[tokio::test]
async fn with_the_switch_off_a_range_ends_at_the_first_episode_its_provider_fails() {
    let kitsu = kitsu_counted(&serde_json::json!({ "en_jp": "Show 1" }), 8).await;
    let holding = Holding {
        sites: [(1..=8).collect(), (1..=8).collect()],
        listing: (1..=8).collect(),
    };
    let seated = seated_with(&kitsu, false, &holding, "Show 1", |table| {
        table.stream_from(
            7006,
            "sub",
            Answer::fails(|| AniError::Upstream { status: 503 }),
        )
    });
    // The health of the sources is the video sources' own: the released
    // range reads none of it.
    for id in ORDER.iter().copied() {
        health::record(
            &seated.state.cache_pool,
            id,
            Outcome::Failed(Failure::AtOnce),
            crate::sources::facts::now(),
        );
    }
    let (outcome, calls, progress, dest) = five_to_eight(&seated, false).await;
    let error = outcome.expect_err("episode 6 fails");
    assert!(
        matches!(error, AniError::Upstream { status: 503 }),
        "{error:?}"
    );
    assert_eq!(error.key(), "error.network.upstream");
    assert_eq!(calls.lines().count(), 1, "one transfer: {calls}");
    assert_eq!(files(dest.path()), ["Show 1 Episode 5.mp4"]);
    assert!(
        progress.iter().any(|l| l == "Playing episode 6"),
        "{progress:?}"
    );
    assert!(
        !progress.iter().any(|l| l == "Playing episode 7"),
        "{progress:?}"
    );
    // Nothing past episode 6 was asked of the provider, and no source
    // asked by number was asked anything.
    let asked = format!("{:?}", seated.table.asked());
    for later in ["7007", "7008"] {
        assert!(!asked.contains(later), "{asked}");
    }
    assert!(asked.contains("7006"), "{asked}");
    for site in &seated.sites {
        assert_eq!(site.asked(), []);
    }
}
