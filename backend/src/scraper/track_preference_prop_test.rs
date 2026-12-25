//! Property coverage for whether a listing holds the language the
//! viewer wants.

use proptest::prelude::*;

use super::*;

/// Tags as listings and settings spell them, a few that name no
/// language among them.
fn tag() -> impl Strategy<Value = String> {
    prop::sample::select(vec![
        "en", "en-US", "es", "es-419", "pt", "pt-BR", "ru", "ja", "fr", "zh-Hant", "", "x", "123",
    ])
    .prop_map(str::to_string)
}

/// Tags that name a language.
fn language() -> impl Strategy<Value = String> {
    prop::sample::select(vec![
        "en", "es", "es-419", "pt-BR", "ru", "ja", "fr", "zh-Hant",
    ])
    .prop_map(str::to_string)
}

fn track() -> impl Strategy<Value = SubtitleTrack> {
    (tag(), "[A-Za-z ]{0,8}", any::<bool>()).prop_map(|(lang, label, default)| SubtitleTrack {
        lang,
        label,
        default,
        url: String::new(),
    })
}

fn tracks() -> impl Strategy<Value = Vec<SubtitleTrack>> {
    prop::collection::vec(track(), 0..6)
}

fn of(lang: &str) -> SubtitleTrack {
    SubtitleTrack {
        lang: lang.to_string(),
        label: String::new(),
        default: false,
        url: String::new(),
    }
}

proptest! {
    /// A viewer who names no language lacks nothing.
    #[test]
    fn no_language_wanted_is_found_everywhere(tracks in tracks()) {
        let wanted = Wanted { remembered: None, locale: "" };
        prop_assert!(has_wanted(&tracks, wanted));
    }

    /// More tracks never lose the language a listing already had.
    #[test]
    fn more_tracks_never_lose_the_wanted_language(
        first in tracks(),
        more in tracks(),
        remembered in prop::option::of(tag()),
        locale in tag(),
    ) {
        let wanted = Wanted { remembered: remembered.as_deref(), locale: &locale };
        if has_wanted(&first, wanted) {
            let all: Vec<SubtitleTrack> = first.iter().chain(&more).cloned().collect();
            prop_assert!(has_wanted(&all, wanted));
        }
    }

    /// A listing with no tracks lacks any language a viewer names.
    #[test]
    fn no_tracks_lack_a_named_language(
        remembered in prop::option::of(language()),
        locale in language(),
    ) {
        let wanted = Wanted { remembered: remembered.as_deref(), locale: &locale };
        prop_assert!(!has_wanted(&[], wanted));
    }

    /// A track in the remembered language is the wanted one, whatever
    /// else is listed and whatever the app's language.
    #[test]
    fn the_remembered_language_is_found(
        remembered in language(),
        locale in tag(),
        others in tracks(),
        at in 0usize..6,
    ) {
        let mut all = others;
        all.insert(at.min(all.len()), of(&remembered));
        let wanted = Wanted { remembered: Some(&remembered), locale: &locale };
        prop_assert!(has_wanted(&all, wanted));
    }

    /// With nothing remembered, a track in the app's language is the
    /// wanted one.
    #[test]
    fn the_apps_language_is_found_when_nothing_is_remembered(
        locale in language(),
        others in tracks(),
        at in 0usize..6,
    ) {
        let mut all = others;
        all.insert(at.min(all.len()), of(&locale));
        let wanted = Wanted { remembered: None, locale: &locale };
        prop_assert!(has_wanted(&all, wanted));
    }

    /// Whether a track is marked default says nothing of its language.
    #[test]
    fn a_default_mark_finds_no_language(
        tracks in tracks(),
        remembered in prop::option::of(tag()),
        locale in tag(),
    ) {
        let wanted = Wanted { remembered: remembered.as_deref(), locale: &locale };
        let bare: Vec<SubtitleTrack> = tracks
            .iter()
            .map(|t| SubtitleTrack { default: !t.default, ..t.clone() })
            .collect();
        prop_assert_eq!(has_wanted(&tracks, wanted), has_wanted(&bare, wanted));
    }
}
