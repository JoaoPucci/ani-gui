//! What a request asks the video sources, and which version a play
//! says it played.

use proptest::prelude::*;

use super::*;
use crate::offer::plan::Which;
use crate::offer::play::Resolved;
use crate::sources::Served;

fn request(caption: Option<&'static str>, mode: &'static str) -> Request<'static> {
    Request {
        kitsu: "1",
        title: "Show 1",
        aliases: &[],
        year: Some(1998),
        subtype: Some("TV"),
        episode_count: Some(2),
        mode,
        caption,
        locale: "pt-BR",
        quality: "720",
        class: RequestClass::ViewerPlay,
    }
}

#[test]
fn the_standard_copy_is_the_numbered_one_and_names_none() {
    assert_eq!(copy_named(None), None);
    assert_eq!(copy_named(Some(VersionKind::Standard)), None);
    assert_eq!(
        copy_named(Some(VersionKind::Uncensored)).as_deref(),
        Some("uncensored")
    );
}

#[test]
fn a_request_asks_for_its_episode_audio_quality_and_captions() {
    let wanted = request(Some("es-419"), "dub").wanted(" 7 ", None, Copies::FallBack);
    assert_eq!(wanted.show.kitsu_id, "1");
    assert_eq!(wanted.show.episode, Some(7));
    assert_eq!(wanted.ask.episode, "7");
    assert_eq!(wanted.ask.audio, Audio::Dub);
    assert_eq!(wanted.ask.quality, "720");
    assert_eq!(wanted.ask.captions.remembered.as_deref(), Some("es-419"));
    assert_eq!(wanted.ask.captions.locale, "pt-BR");
    assert_eq!((wanted.year, wanted.episode_count), (Some(1998), Some(2)));
}

#[test]
fn an_extra_is_asked_by_its_tag_and_reads_no_episode_page() {
    let wanted = request(None, "sub").wanted("12.5", None, Copies::FallBack);
    assert_eq!(wanted.ask.episode, "12.5");
    assert_eq!(wanted.show.episode, None);
}

proptest! {
    #[test]
    fn captions_switched_off_want_no_language_in_either_audio(
        caption in prop_oneof![Just("off".to_string()), "[a-zA-Z-]{0,8}"],
        mode in prop_oneof![Just("sub"), Just("dub")],
    ) {
        let caption: &'static str = Box::leak(caption.into_boxed_str());
        let wanted = request(Some(caption), mode).wanted("1", None, Copies::FallBack);
        let captions = &wanted.ask.captions;
        if caption == "off" {
            // Nothing is lacking, so no source is asked for its subtitles,
            // not even for the app's language (pt-BR here).
            prop_assert!(captions.found_in(&[]));
            prop_assert!(captions.found_among(&["en".to_string()]));
        } else {
            prop_assert_eq!(captions.remembered.as_deref(), Some(caption));
        }
    }

    #[test]
    fn any_mode_but_dub_asks_the_subtitled_audio(mode in "[a-z]{0,5}") {
        let mode: &'static str = Box::leak(mode.into_boxed_str());
        let wanted = request(None, mode).wanted("1", None, Copies::FallBack);
        prop_assert_eq!(wanted.ask.audio, if mode == "dub" { Audio::Dub } else { Audio::Sub });
    }
}

#[test]
fn the_page_is_told_the_play_is_still_working_and_never_which_site() {
    for &id in crate::sources::registry::ORDER {
        let mut lines = Vec::new();
        told_still_working(&mut |line| lines.push(line))(id);
        assert_eq!(lines, [ProgressLine::StillWorking], "{id:?}");
        // A download's line is a stable key the dock translates.
        assert_eq!(still_downloading(id), "status.download.still_looking");
    }
}

/// What the listing source served, asked for `requested`: the row it
/// matched, as the entry numbers it (`row`), the number an earlier
/// version gave that row (`former`), and whether it sits past a count
/// no reading reached (`unverified`).
fn listed(row: &str, former: Option<&str>, unverified: bool) -> Resolved {
    listed_row_served(row, former, unverified)
}

fn listed_row_served(row: &str, former: Option<&str>, unverified: bool) -> Resolved {
    Resolved {
        show: crate::sources::ShowQuery {
            kitsu_id: "1".into(),
            title: "Show 1".into(),
            aliases: Vec::new(),
            mal_id: None,
            episode_count: Some(24),
            year: None,
            subtype: None,
            status: None,
            filing: crate::sources::Filing::Unread,
            episodes: Vec::new(),
        },
        played: crate::offer::run::Played {
            source: crate::sources::registry::ORDER[0],
            which: Which::AsAsked,
            served: Served {
                stream: crate::sources::ResolvedStream {
                    url: "https://cdn.invalid/master.m3u8".into(),
                    referer: None,
                    subtitles: Vec::new(),
                    read_from: Default::default(),
                    separate_audio: false,
                },
                length_secs: None,
                audio_languages: Vec::new(),
                listed: Some(crate::sources::contract::ListedRow {
                    title: "Show One".into(),
                    episode: row.into(),
                    former: former.map(Into::into),
                    unverified,
                    copy: None,
                }),
            },
            alone: false,
        },
    }
}

fn play_args(episode: &str) -> PlayArgs {
    serde_json::from_value(serde_json::json!({
        "title": "Show 1",
        "episode": episode,
        "mode": "sub",
        "kitsu_id": "1",
    }))
    .expect("play args")
}

fn bare_session() -> CreateSessionResponse {
    CreateSessionResponse {
        session_id: "s".into(),
        media_url: "http://127.0.0.1/s/x".into(),
        media_kind: MediaKind::Hls,
        cache_hit: false,
        subtitles: Vec::new(),
        versions: Vec::new(),
        version: None,
        episode: None,
        former_episode: None,
        episode_unverified: false,
        own_listing: false,
        line_kept: false,
        dub_check: false,
        guess_settle: None,
    }
}

#[test]
fn a_play_asked_by_a_rows_former_number_records_the_row_it_served() {
    // A recap an earlier version called 24.5 is 12.5 now: the watch,
    // the row mark-watched reads, and the session all name 12.5, and
    // the session names 24.5 as the number the episode had, which a
    // position kept from then is under.
    let resolved = listed("12.5", Some("24.5"), false);
    let watch = watch_of("1", &resolved, "24.5");
    assert_eq!(watch.ep_no, "12.5");

    let row = kept_row(&watch, &resolved.played, None);
    assert_eq!(row.played.as_deref(), Some("12.5"));
    assert_eq!(row.former_episode.as_deref(), Some("24.5"));

    let session = answered(bare_session(), watch.clone(), &resolved.played.served, None);
    assert_eq!(session.episode.as_deref(), Some("12.5"));
    assert_eq!(session.former_episode.as_deref(), Some("24.5"));

    // The renderer marks the episode the session played watched, so
    // the row is kept under that episode's key.
    assert_eq!(
        kept_key(&play_args("24.5"), &watch),
        play_args("12.5").resolution_key()
    );
}

#[test]
fn a_play_asked_by_the_rows_own_number_keeps_its_row_under_its_own_key() {
    let resolved = listed("41", None, false);
    let watch = watch_of("1", &resolved, "41.0");
    assert_eq!(
        kept_key(&play_args("41.0"), &watch),
        play_args("41.0").resolution_key()
    );
}

#[test]
fn a_source_asked_by_number_serves_the_number_asked() {
    let mut resolved = listed("3", None, false);
    resolved.played.served.listed = None;
    let watch = watch_of("1", &resolved, " 3 ");
    assert_eq!(watch.ep_no, "3");
    let row = kept_row(&watch, &resolved.played, None);
    assert_eq!(row.former_episode, None);
    assert!(!row.episode_unverified);
    let session = answered(bare_session(), watch, &resolved.played.served, None);
    assert_eq!(session.former_episode, None);
    assert!(!session.episode_unverified);
}

#[test]
fn a_row_past_a_count_no_reading_reached_is_unverified_in_the_row_and_the_session() {
    // An appended extra or a whole episode, unknown which: the
    // renderer writes no tracker progress for it.
    let resolved = listed("25", None, true);
    let watch = watch_of("1", &resolved, "25");
    let row = kept_row(&watch, &resolved.played, None);
    assert!(row.episode_unverified);
    let session = answered(bare_session(), watch, &resolved.played.served, None);
    assert!(session.episode_unverified);
}

#[test]
fn a_prefetch_is_a_play_the_app_prepares_and_a_play_is_a_viewers() {
    for (prefetch, class) in [
        (true, RequestClass::Preparing),
        (false, RequestClass::ViewerPlay),
    ] {
        let mut args = play_args("3");
        args.prefetch = prefetch;
        let wanted = Request::of_play(&args, "1", "en").wanted("3", None, Copies::FallBack);
        assert_eq!(wanted.class, class, "prefetch {prefetch}");
    }
}

#[test]
fn the_version_said_to_have_played_is_the_copy_that_served() {
    use VersionKind::{Standard, Uncensored};
    for (asked, which, listed, said) in [
        // The source names the copy that served: that one, whatever
        // was asked.
        (
            None,
            Which::AsAsked,
            Some(Some(Uncensored)),
            Some(Uncensored),
        ),
        (
            Some(Standard),
            Which::AsAsked,
            Some(Some(Uncensored)),
            Some(Uncensored),
        ),
        (None, Which::AsAsked, Some(Some(Standard)), Some(Standard)),
        (
            Some(Uncensored),
            Which::Default,
            Some(Some(Standard)),
            Some(Standard),
        ),
        // A show listed once, or a source asked by number: the copy
        // asked when its step served, none when the numbered copy did.
        (Some(Standard), Which::AsAsked, None, Some(Standard)),
        (
            Some(Uncensored),
            Which::AsAsked,
            Some(None),
            Some(Uncensored),
        ),
        (Some(Uncensored), Which::Default, None, None),
        (None, Which::Default, Some(None), None),
    ] {
        let mut played = listed_row_served("3", None, false).played;
        played.which = which;
        match listed {
            Some(copy) => played.served.listed.as_mut().expect("listed").copy = copy,
            None => played.served.listed = None,
        }
        assert_eq!(
            played_version(asked, &played),
            said,
            "{asked:?} {which:?} {listed:?}"
        );
    }
}

proptest! {
    /// Whatever the stream names of its page, the session a play opens
    /// and the row it keeps name it as the source that served it, and
    /// the session asks the audio of the play's mode.
    #[test]
    fn a_plays_origin_is_its_source_and_the_page_its_stream_names(
        server in proptest::option::of("[A-Za-z0-9-]{1,8}"),
        host in proptest::option::of("[a-z0-9-]{1,10}\\.[a-z]{2,4}"),
        dub in any::<bool>(),
    ) {
        let mut resolved = listed("3", None, false);
        resolved.played.served.stream.read_from = crate::scraper::provider::ReadFrom {
            server: server.clone(),
            host: host.clone(),
        };
        let expected = crate::scraper::play_origin::PlayOrigin {
            site: resolved.played.source.label().to_string(),
            server,
            host,
        };
        let session = session_args(&resolved.played, if dub { "dub" } else { "sub" });
        prop_assert_eq!(session.origin.as_ref(), Some(&expected));
        prop_assert_eq!(
            session.audio,
            Some(if dub {
                crate::scraper::audio_track::Wanted::Dubbed
            } else {
                crate::scraper::audio_track::Wanted::Original
            })
        );
        let watch = watch_of("1", &resolved, "3");
        prop_assert_eq!(kept_row(&watch, &resolved.played, None).origin, Some(expected));
    }
}

/// The session a play opens, and the row it keeps for mark-watched,
/// name where the stream came from: the source that served it, the
/// server its listing named, and the host of its page as the stream
/// names it. The session asks the audio of the play's mode.
#[test]
fn a_plays_session_and_kept_row_name_the_source_server_and_host_that_served_it() {
    let mut resolved = listed("3", None, false);
    resolved.played.served.stream.read_from = crate::scraper::provider::ReadFrom {
        server: Some("HD-1".into()),
        host: Some("host-b.example".into()),
    };
    let expected = crate::scraper::play_origin::PlayOrigin {
        site: resolved.played.source.label().to_string(),
        server: Some("HD-1".into()),
        host: Some("host-b.example".into()),
    };
    let session = session_args(&resolved.played, "dub");
    assert_eq!(session.origin.as_ref(), Some(&expected));
    assert_eq!(
        session.audio,
        Some(crate::scraper::audio_track::Wanted::Dubbed)
    );
    let watch = watch_of("1", &resolved, "3");
    assert_eq!(
        kept_row(&watch, &resolved.played, None).origin,
        Some(expected)
    );
}
