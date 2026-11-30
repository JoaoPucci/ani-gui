//! The download tools' arguments for a hint, and for none.

use super::*;
use proptest::prelude::*;

fn hint(language: &str, others: &[&str]) -> AudioHint {
    AudioHint {
        language: language.into(),
        others: others.iter().map(|o| (*o).to_string()).collect(),
    }
}

#[test]
fn ytdlp_takes_the_languages_rendition_first_then_its_own_default() {
    assert_eq!(
        ytdlp_format(Some(&hint("en", &["ja"]))),
        ["-f", "bv*+ba[language=en]/bv*+ba/b"]
    );
}

#[test]
fn ffmpeg_discards_every_other_language() {
    assert_eq!(
        ffmpeg_discards(Some(&hint("en", &["ja", "es"]))),
        [
            "-discard:a:m:language:ja",
            "all",
            "-discard:a:m:language:es",
            "all"
        ]
    );
    assert!(ffmpeg_discards(Some(&hint("en", &[]))).is_empty());
}

#[test]
fn no_hint_is_no_arguments() {
    assert!(ytdlp_format(None).is_empty());
    assert!(ffmpeg_discards(None).is_empty());
}

fn tag() -> impl Strategy<Value = String> {
    "[a-z]{2,3}(-[A-Z]{2})?"
}

proptest! {
    /// The format names the hinted language once, in its first
    /// alternative, and always falls back to yt-dlp's own default.
    #[test]
    fn the_format_falls_back_to_the_default(language in tag(), others in proptest::collection::vec(tag(), 0..4)) {
        let others: Vec<&str> = others.iter().map(String::as_str).collect();
        let args = ytdlp_format(Some(&hint(&language, &others)));
        prop_assert_eq!(args.len(), 2);
        prop_assert_eq!(args[0].as_str(), "-f");
        let alternatives: Vec<&str> = args[1].split('/').collect();
        prop_assert_eq!(alternatives[0], format!("bv*+ba[language={language}]"));
        prop_assert_eq!(&alternatives[1..], &["bv*+ba", "b"]);
    }

    /// ffmpeg discards one stream specifier per other language, never
    /// the hinted one, each followed by `all`.
    #[test]
    fn ffmpeg_never_discards_the_hinted_language(language in tag(), others in proptest::collection::vec(tag(), 0..4)) {
        let others: Vec<String> = others.into_iter().filter(|o| *o != language).collect();
        let refs: Vec<&str> = others.iter().map(String::as_str).collect();
        let args = ffmpeg_discards(Some(&hint(&language, &refs)));
        prop_assert_eq!(args.len(), 2 * others.len());
        for (pair, other) in args.chunks(2).zip(&others) {
            prop_assert_eq!(&pair[0], &format!("-discard:a:m:language:{other}"));
            prop_assert_eq!(pair[1].as_str(), "all");
            prop_assert_ne!(other, &language);
        }
    }
}
