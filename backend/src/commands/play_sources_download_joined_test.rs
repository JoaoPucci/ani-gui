//! A range across a file that holds two episodes: the file is
//! downloaded once, and the episode it holds besides its own is
//! reported as included in it.

use super::*;
#[cfg(unix)]
use crate::api::play_routes::tests::Holding;

#[test]
fn an_episode_the_last_file_holds_is_reported_included_in_it() {
    let held = Some((1, 2));
    assert_eq!(
        included(held, "2").as_deref(),
        Some("status.download.included 2 1")
    );
    for (held, episode) in [
        (held, "1"),
        (held, "3"),
        (held, "2.5"),
        (held, "two"),
        (None, "2"),
    ] {
        assert_eq!(included(held, episode), None, "{held:?} {episode}");
    }
    assert_eq!(
        included(Some((4, 6)), "6").as_deref(),
        Some("status.download.included 6 4")
    );
}

/// What a range of 1 to 2 did, with the first source keeping 1's file
/// as holding 2 too, the sites holding what `holding` says, and `before`
/// run on the show's folder first.
#[cfg(unix)]
struct Ranged {
    progress: Vec<String>,
    folder: std::path::PathBuf,
    calls: String,
    asked: Vec<(u32, u32)>,
    /// The range's failure, when it failed.
    failed: Option<AniError>,
    _dest: tempfile::TempDir,
}

#[cfg(unix)]
async fn range_over_a_joined_file(
    holding: &Holding,
    before: impl FnOnce(&std::path::Path),
) -> Ranged {
    let ranged = range_of(holding, true, "1-2", before).await;
    assert!(ranged.failed.is_none(), "{:?}", ranged.failed);
    ranged
}

/// What the range `episode` did, with the first source keeping 1's
/// file as holding 2 too, the sites holding what `holding` says, and
/// `before` run on the show's folder first: in the video sources with
/// the switch `on`, and the released download with it off.
#[cfg(unix)]
async fn range_of(
    holding: &Holding,
    on: bool,
    episode: &str,
    before: impl FnOnce(&std::path::Path),
) -> Ranged {
    range_kept_by(
        holding,
        on,
        episode,
        crate::sources::registry::ORDER[0],
        before,
    )
    .await
}

/// [`range_of`], with `keeper` the source keeping 1's file as holding 2.
#[cfg(unix)]
async fn range_kept_by(
    holding: &Holding,
    on: bool,
    episode: &str,
    keeper: crate::sources::SourceId,
    before: impl FnOnce(&std::path::Path),
) -> Ranged {
    use crate::api::play_routes::tests::{kitsu, seated};
    use crate::sources::facts::ShowScope;
    use crate::sources::joins::{self, Join};

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, on, holding);
    let join = Join {
        first: 1,
        last: 2,
        secs: 2_868,
        split: 1_440,
    };
    joins::record(
        &seated.state.cache_pool,
        &ShowScope::new(keeper, "1", crate::sources::Audio::Sub),
        join,
    );
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let folder = dest.path().join("Show 1");
    std::fs::create_dir_all(&folder).expect("the show's folder");
    before(&folder);
    let log = dest.path().join("calls.log");
    super::tests::stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": episode, "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let tools = bin.path().display().to_string();
    let mut progress: Vec<String> = Vec::new();
    let record = |p: DownloadProgress| progress.push(p.line);
    let done = match futures_util::FutureExt::now_or_never(crate::offer::mode::of(&seated.state))
        .expect("settled")
    {
        crate::offer::Mode::Sources(on) => {
            download_with_tools(&seated.state, on, &args, &tools, record).await
        }
        crate::offer::Mode::Legacy => {
            super::super::download::download_with_tools(&seated.state, &args, &tools, record).await
        }
    };
    Ranged {
        failed: done.err(),
        progress,
        folder,
        calls: std::fs::read_to_string(&log).unwrap_or_default(),
        asked: seated.sites[0].asked(),
        _dest: dest,
    }
}

#[cfg(unix)]
#[tokio::test]
async fn a_range_downloads_a_file_holding_two_episodes_once() {
    let ranged = range_over_a_joined_file(&Holding::everything(), |_| {}).await;
    let (progress, folder, calls) = (&ranged.progress, &ranged.folder, &ranged.calls);
    assert!(folder.join("Show 1 Episode 1.mp4").exists());
    assert!(!folder.join("Show 1 Episode 2.mp4").exists());
    assert!(
        progress.contains(&"status.download.included 2 1".to_string()),
        "{progress:?}"
    );
    assert!(
        !progress.contains(&"Playing episode 2".to_string()),
        "{progress:?}"
    );
    assert!(!calls.contains("/1/2/master.m3u8"), "{calls}");
    assert_eq!(ranged.asked, vec![(1, 1)], "episode 2 not asked");
}

/// The file at 1's name stays as it was, and nothing says it holds 2:
/// the file the range resolved, which would have, was never kept. So 2
/// is downloaded as its own episode.
#[cfg(unix)]
#[tokio::test]
async fn a_file_already_at_the_first_episodes_name_holds_nothing_more_for_the_range() {
    let ranged = range_over_a_joined_file(&Holding::everything(), |folder| {
        std::fs::write(folder.join("Show 1 Episode 1.mp4"), "episode 1 alone").expect("a file");
    })
    .await;
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert_eq!(
        std::fs::read_to_string(folder.join("Show 1 Episode 1.mp4")).expect("kept"),
        "episode 1 alone"
    );
    assert!(
        progress.contains(&"status.download.already_here".to_string()),
        "{progress:?}"
    );
    assert!(
        !progress.contains(&"status.download.included 2 1".to_string()),
        "{progress:?}"
    );
    assert!(folder.join("Show 1 Episode 2.mp4").exists(), "{progress:?}");
}

/// The file at 1's name stays, and nothing has 2 apart. Nothing says
/// what the file found there holds (the file the range resolved for 1
/// holds 2, but it was not kept), so 2 is reported missing, as an
/// episode nobody has, and the range goes on rather than ending there.
#[cfg(unix)]
#[tokio::test]
async fn an_episode_nothing_has_beside_a_file_found_at_the_first_name_is_reported_missing() {
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let ranged = range_over_a_joined_file(&holding, |folder| {
        std::fs::write(folder.join("Show 1 Episode 1.mp4"), "episode 1").expect("a file");
    })
    .await;
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(
        progress.contains(&"status.download.already_here".to_string()),
        "{progress:?}"
    );
    assert!(
        progress.contains(&"status.download.missing 2 1".to_string()),
        "{progress:?}"
    );
    assert!(
        !progress
            .iter()
            .any(|l| l.starts_with("status.download.included")),
        "{progress:?}"
    );
    assert!(!folder.join("Show 1 Episode 2.mp4").exists());
}

/// A file a range fetched holding 1 and 2 is known to hold 2 when a
/// later range finds it at 1's name: 2 is reported included in it, and
/// not asked for.
#[cfg(unix)]
#[tokio::test]
async fn a_file_a_range_fetched_holding_two_episodes_still_holds_both_when_found_again() {
    use crate::api::play_routes::tests::{kitsu, seated};
    use crate::sources::facts::ShowScope;
    use crate::sources::joins::{self, Join};
    use crate::sources::registry::ORDER;

    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let join = Join {
        first: 1,
        last: 2,
        secs: 2_868,
        split: 1_440,
    };
    joins::record(
        &seated.state.cache_pool,
        &ShowScope::new(ORDER[0], "1", crate::sources::Audio::Sub),
        join,
    );
    let (bin, dest) = (
        tempfile::tempdir().expect("bin"),
        tempfile::tempdir().expect("dest"),
    );
    let log = dest.path().join("calls.log");
    super::tests::stage_tool(bin.path(), &log);
    let args: DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "Show 1", "episode": "1-2", "mode": "sub", "kitsu_id": "1", "locale": "",
        "download_dir": dest.path().to_string_lossy(),
    }))
    .expect("args");
    let on = match futures_util::FutureExt::now_or_never(crate::offer::mode::of(&seated.state))
        .expect("settled")
    {
        crate::offer::Mode::Sources(on) => on,
        crate::offer::Mode::Legacy => panic!("the switch is off"),
    };
    let path = bin.path().display().to_string();
    download_with_tools(&seated.state, on, &args, &path, |_| {})
        .await
        .expect("the range downloads");
    let mut again: Vec<String> = Vec::new();
    download_with_tools(&seated.state, on, &args, &path, |p| again.push(p.line))
        .await
        .expect("the range downloads again");
    assert!(
        again.contains(&"status.download.already_here".to_string()),
        "{again:?}"
    );
    assert!(
        again.contains(&"status.download.included 2 1".to_string()),
        "{again:?}"
    );
    assert!(!dest
        .path()
        .join("Show 1")
        .join("Show 1 Episode 2.mp4")
        .exists());
    assert!(
        seated.sites[0]
            .asked()
            .iter()
            .all(|(_, episode)| *episode == 1),
        "episode 2 never asked: {:?}",
        seated.sites[0].asked()
    );
}

/// The report for an episode whose play failed: missing, naming the
/// file before it that may hold it, only when the source's file there
/// holds it and nothing has it apart; any other failure ends the range.
#[test]
fn an_episode_nothing_has_beside_a_file_that_may_hold_it_is_reported_missing_from_it() {
    assert_eq!(
        missing_when_none_has(Some((1, 2)), "2", AniError::EpisodeUnavailable).ok(),
        Some("status.download.missing 2 1".to_string())
    );
    assert_eq!(
        missing_when_none_has(Some((1, 2)), "2", AniError::NoDub { sub_served: true }).ok(),
        Some("status.download.missing 2 1".to_string())
    );
    for (unsure, episode, error) in [
        (None, "2", AniError::EpisodeUnavailable),
        (Some((1, 2)), "3", AniError::EpisodeUnavailable),
        (Some((1, 2)), "1", AniError::EpisodeUnavailable),
        (Some((1, 2)), "2", AniError::NotPlayableNow),
        (Some((1, 2)), "2", AniError::Upstream { status: 503 }),
    ] {
        assert!(
            missing_when_none_has(unsure, episode, error).is_err(),
            "{unsure:?} {episode}"
        );
    }
}

/// What a range does with an episode whose play failed: missing from
/// the file before it, when that may hold it; skipped as unavailable,
/// the range going on, when nothing has it; any other failure ends it.
/// A single episode is never skipped: its failure is the download's.
#[test]
fn a_range_skips_an_episode_nothing_has_and_goes_on() {
    assert_eq!(
        range_report(true, None, "5", AniError::EpisodeUnavailable).ok(),
        Some(format!("{UNAVAILABLE} 5"))
    );
    assert_eq!(
        range_report(true, None, "5", AniError::NoDub { sub_served: true }).ok(),
        Some("status.download.unavailable 5".to_string())
    );
    // An episode the file before may hold is still reported missing
    // from it.
    assert_eq!(
        range_report(true, Some((1, 2)), "2", AniError::EpisodeUnavailable).ok(),
        Some("status.download.missing 2 1".to_string())
    );
    // Past what that file may hold, it is skipped as any other.
    assert_eq!(
        range_report(true, Some((1, 2)), "3", AniError::EpisodeUnavailable).ok(),
        Some("status.download.unavailable 3".to_string())
    );
    for (range, error) in [
        (true, AniError::NotPlayableNow),
        (true, AniError::Upstream { status: 503 }),
        (false, AniError::EpisodeUnavailable),
        (false, AniError::NoDub { sub_served: false }),
    ] {
        assert!(
            range_report(range, None, "5", error.clone()).is_err(),
            "{range} {error:?}"
        );
    }
}

proptest::proptest! {
    /// A range goes on exactly when nothing has the episode: missing when
    /// the file before may hold it, unavailable otherwise. Any other
    /// failure the backend has, and any failure of a single episode,
    /// ends the download.
    #[test]
    fn a_range_goes_on_exactly_when_nothing_has_the_episode(
        range in proptest::bool::ANY,
        unsure in proptest::option::of((1u32..40, 0u32..4)),
        n in 1u32..50,
        error in proptest::sample::select(crate::error::variants::every_variant()),
    ) {
        let unsure = unsure.map(|(first, more)| (first, first + more));
        // Written out rather than asked of `nothing_has`, which the
        // report is made by: the two failures that say nothing has the
        // episode in the audio asked.
        let nothing_has = matches!(error, AniError::EpisodeUnavailable | AniError::NoDub { .. });
        let may_hold = unsure.is_some_and(|(first, last)| first < n && n <= last);
        let reported = range_report(range, unsure, &n.to_string(), error);
        if !(range && nothing_has) {
            proptest::prop_assert!(reported.is_err());
        } else if may_hold {
            let first = unsure.map(|(first, _)| first).unwrap_or_default();
            proptest::prop_assert_eq!(reported.ok(), Some(format!("status.download.missing {n} {first}")));
        } else {
            proptest::prop_assert_eq!(reported.ok(), Some(format!("status.download.unavailable {n}")));
        }
    }
}

proptest::proptest! {
    /// An episode is reported included exactly when the last file holds
    /// it besides its own first episode, and the report names both.
    #[test]
    fn an_episode_is_included_exactly_when_the_last_file_holds_it_besides_its_first(
        first in 0u32..50,
        more in 0u32..4,
        n in 0u32..60,
    ) {
        let last = first + more;
        let report = included(Some((first, last)), &n.to_string());
        if first < n && n <= last {
            proptest::prop_assert_eq!(report, Some(format!("{INCLUDED} {n} {first}")));
        } else {
            proptest::prop_assert_eq!(report, None);
        }
        proptest::prop_assert_eq!(included(None, &n.to_string()), None);
    }
}

/// A file another copy than the numbered one served holds nothing the
/// numbered copy's file is kept as holding, for the range as for a
/// play.
#[tokio::test]
async fn a_file_another_copy_served_holds_nothing_for_the_range() {
    use crate::api::play_routes::tests::{kitsu, seated, Holding};
    use crate::offer::plan::Which;
    use crate::offer::play::Resolved;
    use crate::offer::run::Played;
    use crate::sources::facts::ShowScope;
    use crate::sources::joins::{self, Join};
    use crate::sources::registry::ORDER;
    use crate::sources::{Audio, Served};

    let resolved = |copy: Option<&str>| {
        let served = Served::stood_in("https://cdn.invalid/1.m3u8".into(), None, Vec::new());
        Resolved {
            show: crate::offer::run::fake::show(),
            played: Played {
                source: ORDER[2],
                which: Which::AsAsked,
                served: copy.map_or(served.clone(), |label| served.in_copy(label)),
                alone: false,
            },
        }
    };
    let kitsu = kitsu().await;
    let seated = seated(&kitsu, true, &Holding::everything());
    let join = Join {
        first: 1,
        last: 2,
        secs: 2_868,
        split: 1_440,
    };
    joins::record(
        &seated.state.cache_pool,
        &ShowScope::new(ORDER[2], "7", Audio::Sub),
        join,
    );
    let ask = crate::offer::run::fake::ask("1");
    assert_eq!(
        holds(&seated.state, "7", &ask, &resolved(None)),
        Some((1, 2))
    );
    assert_eq!(
        holds(&seated.state, "7", &ask, &resolved(Some("uncensored"))),
        None
    );
}

proptest::proptest! {
    /// Missing exactly when nothing has the episode and the file before
    /// it may hold it; the failure otherwise.
    #[test]
    fn an_episode_is_reported_missing_exactly_when_it_may_be_in_the_file_before(
        first in 1u32..40,
        more in 0u32..4,
        n in 1u32..50,
        kind in 0usize..3,
    ) {
        let unsure = Some((first, first + more));
        let error = match kind {
            0 => AniError::EpisodeUnavailable,
            1 => AniError::NoDub { sub_served: false },
            _ => AniError::Upstream { status: 503 },
        };
        let may_hold = first < n && n <= first + more;
        let reported = missing_when_none_has(unsure, &n.to_string(), error);
        if kind < 2 && may_hold {
            proptest::prop_assert_eq!(reported.ok(), Some(format!("status.download.missing {n} {first}")));
        } else {
            proptest::prop_assert!(reported.is_err());
        }
    }
}

/// A range starting at 2, which nothing has apart and the first
/// source keeps inside its file of 1 and 2: the range downloads that
/// file, as a range of 1 to 2 does, and reports 2 included in it,
/// rather than skipping 2 as unavailable.
#[cfg(unix)]
#[tokio::test]
async fn a_range_starting_inside_a_joined_file_nothing_has_apart_downloads_that_file() {
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let ranged = range_of(&holding, true, "2-2", |_| {}).await;
    assert!(ranged.failed.is_none(), "{:?}", ranged.failed);
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(folder.join("Show 1 Episode 1.mp4").exists(), "{progress:?}");
    assert!(!folder.join("Show 1 Episode 2.mp4").exists());
    assert!(
        progress.contains(&"status.download.included 2 1".to_string()),
        "{progress:?}"
    );
    assert!(
        !progress
            .iter()
            .any(|l| l.starts_with("status.download.unavailable")),
        "{progress:?}"
    );
    // The dock goes on naming the episode the range asked for, which
    // the file holds: no episode outside the range is said to play.
    assert!(
        !progress.contains(&"Playing episode 1".to_string()),
        "{progress:?}"
    );
}

/// A range starting at 2 that a source serves apart downloads that
/// file, as a play of 2 would play it: the file of 1 and 2 is not
/// fetched for it.
#[cfg(unix)]
#[tokio::test]
async fn a_range_starting_inside_a_joined_file_takes_the_file_a_source_serves_for_it() {
    let ranged = range_of(&Holding::everything(), true, "2-2", |_| {}).await;
    assert!(ranged.failed.is_none(), "{:?}", ranged.failed);
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(folder.join("Show 1 Episode 2.mp4").exists(), "{progress:?}");
    assert!(
        !folder.join("Show 1 Episode 1.mp4").exists(),
        "{progress:?}"
    );
    assert!(
        !progress
            .iter()
            .any(|l| l.starts_with("status.download.included")),
        "{progress:?}"
    );
}

/// With the switch off the released download runs, reading nothing the
/// sources keep: a range starting at 2 fetches no file of 1 and says
/// nothing of a file holding 2.
#[cfg(unix)]
#[tokio::test]
async fn with_the_switch_off_a_range_starting_inside_a_joined_file_reads_nothing_of_it() {
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let ranged = range_of(&holding, false, "2-2", |_| {}).await;
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(
        !folder.join("Show 1 Episode 1.mp4").exists(),
        "{progress:?}"
    );
    assert!(
        !progress
            .iter()
            .any(|l| l.starts_with("status.download.included")),
        "{progress:?}"
    );
    assert!(
        ranged.asked.is_empty(),
        "no source asked: {:?}",
        ranged.asked
    );
}

/// The file a range falls to must hold the episode. Here the source
/// that keeps 1's file as holding 2 is not the one the plan serves 1
/// from: that one serves 1 alone. A range of 2 then downloads nothing
/// for 2 and reports it unavailable, failing as a range that served
/// nothing fails.
#[cfg(unix)]
#[tokio::test]
async fn a_range_falls_to_no_file_that_does_not_hold_the_episode() {
    use crate::sources::registry::ORDER;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let ranged = range_kept_by(&holding, true, "2-2", ORDER[1], |_| {}).await;
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(
        !folder.join("Show 1 Episode 1.mp4").exists(),
        "{progress:?}"
    );
    assert!(
        progress.contains(&"status.download.unavailable 2".to_string()),
        "{progress:?}"
    );
    assert!(
        matches!(ranged.failed, Some(AniError::EpisodeUnavailable)),
        "{:?}",
        ranged.failed
    );
}

/// A range that downloaded 1 itself, from a source that serves it
/// alone, does not ask for 1 again when 2, which nothing has apart,
/// lies inside another source's file of 1 and 2: that file's first is
/// not one the range left out, so 2 is reported as before.
#[cfg(unix)]
#[tokio::test]
async fn a_range_does_not_fall_back_to_an_episode_it_covers_itself() {
    use crate::sources::registry::ORDER;
    let holding = Holding {
        sites: [vec![1], vec![1]],
        listing: vec![1],
    };
    let ranged = range_kept_by(&holding, true, "1-2", ORDER[1], |_| {}).await;
    let (progress, folder) = (&ranged.progress, &ranged.folder);
    assert!(ranged.failed.is_none(), "{:?}", ranged.failed);
    assert!(folder.join("Show 1 Episode 1.mp4").exists(), "{progress:?}");
    assert_eq!(
        ranged.asked.iter().filter(|asked| asked.1 == 1).count(),
        1,
        "1 asked once: {:?}",
        ranged.asked
    );
    assert!(
        progress.contains(&"status.download.unavailable 2".to_string()),
        "{progress:?}"
    );
}
