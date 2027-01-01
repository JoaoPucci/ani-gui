use super::episode_range;

#[test]
fn episode_range_accepts_ordered_integer_pairs_only() {
    // The UI sends "1-12" for All and "s-e" for Range; a start equal
    // to the end is normalized away by the UI but stays a valid pair.
    assert_eq!(episode_range("1-12"), Some((1, 12)));
    assert_eq!(episode_range("3-3"), Some((3, 3)));
    // Singles — integer and fractional — are the other path's job.
    assert_eq!(episode_range("5"), None);
    assert_eq!(episode_range("6.5"), None);
    // A reversed pair is not a range; it falls through to the
    // single-episode path, where it names no row and dead-ends as
    // the episode's own verdict, EpisodeUnavailable, rather than
    // silently downloading nothing.
    assert_eq!(episode_range("12-1"), None);
    // Fractional halves are not ranges either — the resolver's tag
    // match owns fractional identity.
    assert_eq!(episode_range("1.5-3"), None);
    assert_eq!(episode_range(""), None);
    assert_eq!(episode_range("-"), None);
}

mod props {
    use super::episode_range;
    use proptest::prelude::*;

    proptest! {
        #[test]
        fn every_ordered_pair_parses_and_nothing_else_does(a: u32, b: u32) {
            let joined = format!("{a}-{b}");
            let expected = (a <= b).then_some((a, b));
            prop_assert_eq!(episode_range(&joined), expected);
        }

        #[test]
        fn a_bare_integer_is_never_a_range(n: u32) {
            let single = n.to_string();
            prop_assert_eq!(episode_range(&single), None);
        }
    }
}

/// A range's start resolves against the version the download names
/// when the pick has several, as a single episode does.
#[tokio::test]
async fn a_range_starts_from_the_version_it_names() {
    use super::super::play_native_versions::VersionKind;
    use super::{Attempt, RangeStartAttempt};
    use crate::scraper::provider::BrowseHit;
    use crate::scraper::table_provider::{listing_of, TableProvider};
    let card = |slug: &str, title: &str| BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let provider = TableProvider::new()
        .search_default(vec![
            card("the-show-1", "The Show"),
            card("the-show-2", "The Show (Uncensored)"),
        ])
        .listing(1, listing_of(1, 3))
        .listing(2, listing_of(2, 3))
        .year(1, Some(2020))
        .year(2, Some(2020))
        .stream(1001, "sub", "https://cdn.example/plain/master.m3u8")
        .mode(1001, "sub", true)
        .stream(2001, "sub", "https://cdn.example/uncensored/master.m3u8")
        .mode(2001, "sub", true);
    for (version, slug) in [
        (Some(VersionKind::Standard), "the-show-1"),
        (Some(VersionKind::Uncensored), "the-show-2"),
        (None, "the-show-2"),
    ] {
        let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
            "title": "The Show", "episode": "1-3", "mode": "sub",
            "episode_count": 3, "year": 2020, "subtype": "TV",
        }))
        .expect("args");
        let args = super::DownloadArgs { version, ..args };
        let mut attempt = RangeStartAttempt {
            args: &args,
            first: 1,
            quality: "best",
            locale: "en",
            answered_by: None,
            tail: None,
            heard: None,
        };
        let (picked, served, _) = attempt.run(&provider).await.expect("started");
        assert_eq!(picked.hit.slug, slug, "{version:?}");
        assert_eq!(
            served.hit.slug, slug,
            "{version:?}: the version named served"
        );
    }
}

/// A range starts from a version that carries its mode when the one
/// it names does not.
#[tokio::test]
async fn a_range_in_a_mode_only_the_plain_copy_carries_starts_from_it() {
    use super::super::play_native_versions::VersionKind;
    use super::{Attempt, RangeStartAttempt};
    use crate::error::AniError;
    use crate::scraper::provider::BrowseHit;
    use crate::scraper::table_provider::{listing_of, Answer, TableProvider};
    let card = |slug: &str, title: &str| BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let provider = TableProvider::new()
        .search_default(vec![
            card("the-show-1", "The Show"),
            card("the-show-2", "The Show (Uncensored)"),
        ])
        .listing(1, listing_of(1, 3))
        .listing(2, listing_of(2, 3))
        .year(1, Some(2020))
        .year(2, Some(2020))
        .stream(1001, "dub", "https://cdn.example/plain/master.m3u8")
        .mode(1001, "dub", true)
        .stream_from(2001, "dub", Answer::fails(|| AniError::NoResults))
        .mode(2001, "dub", false);
    let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "1-3", "mode": "dub",
        "episode_count": 3, "year": 2020, "subtype": "TV",
    }))
    .expect("args");
    let args = super::DownloadArgs {
        version: Some(VersionKind::Uncensored),
        ..args
    };
    let mut attempt = RangeStartAttempt {
        args: &args,
        first: 1,
        quality: "best",
        locale: "en",
        answered_by: None,
        tail: None,
        heard: None,
    };
    let (picked, served, first) = attempt.run(&provider).await.expect("started");
    // The first episode streams from the copy that carries the dub,
    // which the start names as the version that served it; the range
    // keeps the version it names for the episodes after it.
    assert_eq!(first.master_url, "https://cdn.example/plain/master.m3u8");
    assert_eq!(served.hit.slug, "the-show-1");
    assert_eq!(picked.hit.slug, "the-show-2");
}

/// A range whose first episode the pick does not carry fails to start —
/// but the pick's listings were at hand, and both versions' are on
/// record for a replay's check of a former number.
#[tokio::test]
async fn a_range_that_fails_to_start_still_records_the_listings_it_picked() {
    use crate::scraper::provider::BrowseHit;
    use crate::scraper::table_provider::{listing_of, TableProvider};
    let card = |slug: &str, title: &str| BrowseHit {
        slug: slug.into(),
        title: title.into(),
        kind: Some("TV".into()),
        jname: None,
    };
    let provider = TableProvider::new()
        .search_default(vec![
            card("the-show-1", "The Show"),
            card("the-show-2", "The Show (Uncensored)"),
        ])
        .listing(1, listing_of(1, 3))
        .listing(2, listing_of(2, 3))
        .year(1, Some(2020))
        .year(2, Some(2020));
    let mut state = crate::commands::play::tests::state_with_proxy_origin();
    state.providers.set_stub(std::sync::Arc::new(provider));
    let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "9-10", "mode": "sub",
        "episode_count": 3, "year": 2020, "subtype": "TV",
    }))
    .expect("args");
    let dest = tempfile::tempdir().expect("dest");
    let started =
        super::download_range(&state, &args, 9, 10, "best", dest.path(), "", &mut |_| {}).await;
    assert!(started.is_err(), "episode 9 is not listed");
    for slug in ["the-show-1", "the-show-2"] {
        let key = crate::scraper::provider::ShowKey::new(
            crate::provider_set::ProviderSet::TEST_DEFAULT,
            slug,
        )
        .to_string();
        assert!(
            crate::commands::listing_tags::get(&state, &key).is_some(),
            "{slug}'s listing is recorded"
        );
    }
}

/// A listing longer than the track cap, every track but the last in
/// a known language the viewer neither picked nor reads the app in,
/// the last in Vietnamese — the one a cut by the locale alone drops.
fn long_listing() -> Vec<crate::scraper::provider::SubtitleTrack> {
    const OTHERS: [&str; 8] = ["de", "fr", "it", "ja", "ko", "nl", "pl", "ru"];
    let cap = crate::proxy::upstream::SUBTITLE_TRACK_CAP;
    (0..=cap)
        .map(|i| crate::scraper::provider::SubtitleTrack {
            lang: if i == cap {
                "vi".into()
            } else {
                OTHERS[i % OTHERS.len()].into()
            },
            label: format!("Track {i}"),
            default: false,
            url: format!("https://cdn.example/subs/{i}.vtt"),
        })
        .collect()
}

/// A download cuts a listing past the track cap as a play does: the
/// show's remembered language first, so the file it writes beside the
/// media carries the language the viewer picked in the player.
#[tokio::test]
async fn a_range_keeps_the_shows_remembered_language_past_the_track_cap() {
    use super::{Attempt, RangeStartAttempt};
    use crate::scraper::provider::{BrowseHit, StreamSource};
    use crate::scraper::table_provider::{listing_of, TableProvider};
    let provider = TableProvider::new()
        .search_default(vec![BrowseHit {
            slug: "the-show-1".into(),
            title: "The Show".into(),
            kind: Some("TV".into()),
            jname: None,
        }])
        .listing(1, listing_of(1, 3))
        .year(1, Some(2020))
        .stream_from(
            1001,
            "sub",
            StreamSource {
                master_url: "https://cdn.example/master.m3u8".into(),
                referer: None,
                subtitles: long_listing(),
                separate_audio: false,
            },
        )
        .mode(1001, "sub", true);
    let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "1-3", "mode": "sub",
        "episode_count": 3, "year": 2020, "subtype": "TV", "caption": "vi",
    }))
    .expect("args");
    let mut attempt = RangeStartAttempt {
        args: &args,
        first: 1,
        quality: "best",
        locale: "en",
        answered_by: None,
        tail: None,
        heard: None,
    };
    let (_, _, first) = attempt.run(&provider).await.expect("started");
    assert!(
        first.subtitles.iter().any(|t| t.lang == "vi"),
        "the remembered language is kept"
    );
}

/// The episodes after a range's first resolve the same way.
#[tokio::test]
async fn a_ranges_later_episode_keeps_the_shows_remembered_language_too() {
    use super::{Attempt, RangeStartAttempt};
    use crate::scraper::provider::{BrowseHit, StreamSource};
    use crate::scraper::table_provider::{listing_of, TableProvider};
    let source = || StreamSource {
        master_url: "https://cdn.example/master.m3u8".into(),
        referer: None,
        subtitles: long_listing(),
        separate_audio: false,
    };
    let provider = TableProvider::new()
        .search_default(vec![BrowseHit {
            slug: "the-show-1".into(),
            title: "The Show".into(),
            kind: Some("TV".into()),
            jname: None,
        }])
        .listing(1, listing_of(1, 3))
        .year(1, Some(2020))
        .stream_from(1001, "sub", source())
        .mode(1001, "sub", true)
        .stream_from(1002, "sub", source())
        .mode(1002, "sub", true);
    let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "1-3", "mode": "sub",
        "episode_count": 3, "year": 2020, "subtype": "TV", "caption": "vi",
    }))
    .expect("args");
    let mut attempt = RangeStartAttempt {
        args: &args,
        first: 1,
        quality: "best",
        locale: "en",
        answered_by: None,
        tail: None,
        heard: None,
    };
    let (picked, _, _) = attempt.run(&provider).await.expect("started");
    let (_, second) = super::resolve_episode(&provider, picked, "2", &args, "best", "en").await;
    let second = second.expect("the second episode resolves");
    assert!(
        second.subtitles.iter().any(|t| t.lang == "vi"),
        "the remembered language is kept"
    );
}

/// A single episode's download asks the resolve for the same.
#[test]
fn a_download_asks_for_the_shows_remembered_language() {
    let args: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "2", "mode": "sub", "caption": "vi",
    }))
    .expect("args");
    assert_eq!(
        args.native_request("best", "en", None, None)
            .wanted
            .remembered,
        Some("vi")
    );
    let off: super::DownloadArgs = serde_json::from_value(serde_json::json!({
        "title": "The Show", "episode": "2", "mode": "sub", "caption": "off",
    }))
    .expect("args");
    assert_eq!(
        off.native_request("best", "en", None, None)
            .wanted
            .remembered,
        None,
        "Off is about showing, not about which tracks to keep"
    );
}

mod wanted_props {
    use proptest::prelude::*;

    proptest! {
        /// A download wants what a play of the same request wants:
        /// the remembered language unless it is Off, and the locale.
        #[test]
        fn a_download_wants_what_the_play_wants(
            caption in proptest::option::of(prop_oneof![
                Just("off".to_string()),
                "[a-z]{2}(-[A-Z0-9]{2,3})?",
            ]),
            locale in prop_oneof![Just("en"), Just("pt-BR"), Just("ja")],
        ) {
            let body = serde_json::json!({
                "title": "The Show", "episode": "2", "mode": "sub", "caption": caption,
            });
            let download: super::super::DownloadArgs =
                serde_json::from_value(body.clone()).expect("download args");
            let play: crate::commands::play::PlayArgs =
                serde_json::from_value(body).expect("play args");
            prop_assert_eq!(download.wanted(locale), play.wanted(locale));
        }
    }
}
