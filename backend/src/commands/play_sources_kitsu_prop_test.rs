//! The Kitsu entry the video sources play for a request.

use proptest::prelude::*;
use serde_json::json;

use super::PlayArgs;

fn args(
    kitsu_id: Option<&str>,
    guess_row: Option<&str>,
    guess_id: Option<&str>,
    shown_id: Option<&str>,
) -> PlayArgs {
    serde_json::from_value(json!({
        "title": "Show",
        "episode": "1",
        "mode": "sub",
        "kitsu_id": kitsu_id,
        "guess_row": guess_row,
        "guess_id": guess_id,
        "shown_id": shown_id,
    }))
    .expect("args")
}

fn id() -> impl Strategy<Value = Option<String>> {
    proptest::option::of("[1-9][0-9]{0,6}")
}

proptest! {
    /// A play no guessed card asked for plays the page's entry: a
    /// guess or a shown show it carries redirects nothing.
    #[test]
    fn a_play_no_card_guessed_plays_its_page(
        kitsu in id(), guess in id(), shown in id(),
    ) {
        let asked = args(kitsu.as_deref(), None, guess.as_deref(), shown.as_deref());
        prop_assert_eq!(asked.sources_kitsu_id(), kitsu.as_deref());
    }

    /// A guessed card's play plays the show its session streams, else
    /// its guess, and never the page's entry.
    #[test]
    fn a_guessed_play_plays_what_its_session_streams(
        kitsu in id(), guess in id(), shown in id(), row in "[a-z]{1,6}:[a-z0-9-]{1,12}",
    ) {
        let asked = args(kitsu.as_deref(), Some(&row), guess.as_deref(), shown.as_deref());
        prop_assert_eq!(asked.sources_kitsu_id(), shown.as_deref().or(guess.as_deref()));
    }
}
