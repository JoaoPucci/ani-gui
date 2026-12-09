//! What a request asks the video sources, and which version a play
//! says it played.

use proptest::prelude::*;

use super::*;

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
    fn captions_switched_off_name_no_language(caption in "[a-zA-Z-]{0,8}") {
        let caption: &'static str = Box::leak(caption.into_boxed_str());
        let wanted = request(Some(caption), "sub").wanted("1", None, Copies::FallBack);
        let remembered = wanted.ask.captions.remembered;
        if caption == "off" {
            prop_assert_eq!(remembered, None);
        } else {
            prop_assert_eq!(remembered.as_deref(), Some(caption));
        }
    }

    #[test]
    fn the_version_said_to_have_played_is_the_asked_one_only_when_its_copy_served(
        asked in proptest::option::of(prop_oneof![Just(VersionKind::Standard), Just(VersionKind::Uncensored)]),
        as_asked in any::<bool>(),
    ) {
        let which = if as_asked { Which::AsAsked } else { Which::Default };
        let said = played_version(asked, which);
        prop_assert_eq!(said, if as_asked { asked } else { None });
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
        let download = still_downloading(id);
        assert!(!download.contains(id.label()), "{download}");
        assert!(!download.is_empty());
    }
}
