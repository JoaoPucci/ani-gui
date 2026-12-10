//! A range across a file that holds two episodes: the file is
//! downloaded once, and the episode it holds besides its own is
//! reported as included in it.

use super::*;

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

#[cfg(unix)]
#[tokio::test]
async fn a_range_downloads_a_file_holding_two_episodes_once() {
    use crate::api::play_routes::tests::{kitsu, seated, Holding};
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
    let mut progress: Vec<String> = Vec::new();
    download_with_tools(
        &seated.state,
        on,
        &args,
        &bin.path().display().to_string(),
        |p| progress.push(p.line),
    )
    .await
    .expect("the range downloads");
    let folder = dest.path().join("Show 1");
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
    let calls = std::fs::read_to_string(&log).expect("the tool ran");
    assert!(!calls.contains("/1/2/master.m3u8"), "{calls}");
    assert_eq!(seated.sites[0].asked(), vec![(1, 1)], "episode 2 not asked");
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
