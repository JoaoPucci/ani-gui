//! Whether a file's subtitles hold the language the viewer wants.

use super::*;
use crate::scraper::provider::SubtitleTrack;

fn track(lang: &str, default: bool) -> SubtitleTrack {
    SubtitleTrack {
        lang: lang.into(),
        label: String::new(),
        default,
        url: format!("https://example.test/{lang}.vtt"),
    }
}

fn captions(remembered: Option<&str>, locale: &str) -> Captions {
    Captions {
        remembered: remembered.map(str::to_owned),
        locale: locale.into(),
    }
}

#[test]
fn the_apps_language_is_found_when_nothing_was_picked() {
    let wanted = captions(None, "pt-BR");
    assert!(wanted.found_in(&[track("en", true), track("pt-BR", false)]));
    assert!(
        wanted.found_in(&[track("pt", false)]),
        "Portuguese of any region"
    );
    assert!(!wanted.found_in(&[track("en", true), track("es", false)]));
}

#[test]
fn a_choice_picked_on_the_show_wins_over_the_apps_language() {
    let wanted = captions(Some("es-419"), "en");
    assert!(wanted.found_in(&[track("es", false)]));
    assert!(
        !wanted.found_in(&[track("en", true)]),
        "the app's language is not the choice"
    );
}

#[test]
fn a_default_track_is_not_the_wanted_language() {
    assert!(!captions(None, "ru").found_in(&[track("en", true)]));
}

#[test]
fn captions_turned_off_want_no_language() {
    let wanted = captions(Some("off"), "ru");
    assert!(wanted.found_in(&[]), "no tracks lack nothing");
    assert!(
        wanted.found_in(&[track("en", false)]),
        "the app's language is not looked for"
    );
    assert!(wanted.found_among(&[]));
}

#[test]
fn a_viewer_who_wants_no_language_lacks_nothing() {
    assert!(captions(None, "").found_in(&[]));
    assert!(captions(None, "").found_in(&[track("en", false)]));
}

#[test]
fn no_tracks_lack_a_wanted_language() {
    assert!(!captions(None, "en").found_in(&[]));
}

#[test]
fn a_noted_list_reads_as_its_tracks_do() {
    let wanted = captions(None, "pt-BR");
    assert!(wanted.found_among(&["en".into(), "pt-BR".into()]));
    assert!(!wanted.found_among(&["en".into()]));
}
