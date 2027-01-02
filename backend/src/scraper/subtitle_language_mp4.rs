//! The ISO 639-2 code an mp4 track's language is written in, read from
//! [`super`]'s table; split from it so each file stays inside the CRAP
//! gate's per-file bar.

/// The ISO 639-2 code of the language `tag`'s primary subtag names, in
/// any casing, a bibliographic code read as the language it stands for
/// (`ger` is `deu`). The terminological code, which an mp4's track
/// header carries (ISO/IEC 14496-12): for a language the table tags
/// with two letters, it lists the bibliographic code first, so the
/// terminological one is the last of three letters. A language it tags
/// with three letters may group a distinct language under it, as `fil`
/// does Tagalog (`tgl`), so there a code is its own: Tagalog is never
/// tagged Filipino. `None` for a language the table does not know.
pub(crate) fn iso639_2(tag: &str) -> Option<&'static str> {
    let primary = tag.split('-').next()?.to_ascii_lowercase();
    let known = super::language_of_code(&primary)?;
    let language = super::LANGUAGES.iter().find(|l| l.tag == known)?;
    if known.len() == 3 {
        return language
            .codes
            .iter()
            .chain(std::iter::once(&language.tag))
            .find(|c| **c == primary)
            .copied();
    }
    language.codes.iter().rev().find(|c| c.len() == 3).copied()
}
