//! Properties of the pages read from an episode's rows in one audio.

use proptest::prelude::*;

use super::*;

fn row(mode: &str, url: String) -> Row {
    Row {
        mode: mode.to_string(),
        name: "HD-1".to_string(),
        embed_url: url,
    }
}

proptest! {
    /// Rows in that audio, laid among rows in other audios, read as
    /// their pages in their order; with none in it, nothing at all.
    #[test]
    fn the_pages_are_the_rows_in_the_audio_in_order(
        wanted in proptest::collection::vec(0u32..1_000, 0..6),
        others in proptest::collection::vec((0u32..1_000, any::<bool>()), 0..6),
        at in proptest::collection::vec(any::<prop::sample::Index>(), 0..6),
        dub in any::<bool>(),
    ) {
        let (audio, other) = if dub { (Audio::Dub, "sub") } else { (Audio::Sub, "dub") };
        let pages: Vec<String> = wanted
            .iter()
            .map(|n| format!("https://host.example/in/{n}"))
            .collect();
        let mut rows: Vec<Row> = pages.iter().map(|url| row(audio.mode(), url.clone())).collect();
        for (i, (n, raw)) in others.iter().enumerate() {
            let mode = if *raw { "raw" } else { other };
            let place = at.get(i).map_or(rows.len(), |at| at.index(rows.len() + 1));
            rows.insert(place, row(mode, format!("https://host.example/out/{n}")));
        }
        let got = in_audio(&rows, audio);
        if pages.is_empty() {
            prop_assert_eq!(got, None);
        } else {
            prop_assert_eq!(got, Some(pages));
        }
    }
}
