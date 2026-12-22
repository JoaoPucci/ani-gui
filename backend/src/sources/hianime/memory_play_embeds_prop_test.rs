//! Properties of the pages read from an episode's rows in one audio.

use proptest::prelude::*;

use super::*;

fn row() -> impl Strategy<Value = Row> {
    (
        prop_oneof![Just("sub"), Just("dub"), Just("raw")],
        0u32..1_000,
    )
        .prop_map(|(mode, n)| Row {
            mode: mode.to_string(),
            name: format!("HD-{n}"),
            embed_url: format!("https://host.example/e/{n}"),
        })
}

proptest! {
    /// The pages are the rows in that audio, in their order, and
    /// nothing at all when none is in it.
    #[test]
    fn the_pages_are_the_rows_in_the_audio_in_order(
        rows in proptest::collection::vec(row(), 0..8),
        dub in any::<bool>(),
    ) {
        let audio = if dub { Audio::Dub } else { Audio::Sub };
        let expected: Vec<String> = rows
            .iter()
            .filter(|row| row.mode == audio.mode())
            .map(|row| row.embed_url.clone())
            .collect();
        let got = in_audio(&rows, audio);
        prop_assert_eq!(got.is_none(), expected.is_empty());
        prop_assert_eq!(got.unwrap_or_default(), expected);
    }
}
