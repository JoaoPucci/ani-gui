//! The language an audio rendition is spoken in, as the audio-track
//! rule reads it; split from [`super`] so each file stays inside the
//! CRAP gate's per-file bar.

use m3u8_rs::AlternativeMedia;

/// The language a rendition is spoken in: the primary subtag its
/// `LANGUAGE` names, or its `NAME` when the `LANGUAGE` names none, with
/// a three-letter code read as the language it stands for (`jpn` is
/// `ja`). `None` when neither names a language.
#[must_use]
pub fn spoken(rendition: &AlternativeMedia) -> Option<String> {
    let from_language = rendition
        .language
        .as_deref()
        .map(|l| crate::scraper::subtitle_language::listed_tag(l, ""));
    [
        from_language,
        Some(crate::scraper::subtitle_language::listed_tag(
            "",
            &rendition.name,
        )),
    ]
    .into_iter()
    .flatten()
    .find_map(|tag| primary_language(&tag))
}

/// The language subtag `tag` opens with, a three-letter code read as
/// the two-letter one it stands for. `None` for the tags that name no
/// language.
fn primary_language(tag: &str) -> Option<String> {
    let primary = tag.split('-').next()?.to_ascii_lowercase();
    if matches!(primary.as_str(), "und" | "mul" | "zxx" | "mis" | "") {
        return None;
    }
    Some(
        crate::scraper::subtitle_language::language_of_code(&primary)
            .map_or(primary, str::to_string),
    )
}
