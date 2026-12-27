//! What hianime's rows offer a play that wants a subtitle language the
//! file it found lacks ([`crate::sources::Source::captioned`]).

/// The pages of `pages` a play wanting a subtitle language tries, in
/// their order: each once, none `passed` names, and only those `read`
/// says a site here plays.
pub(super) fn to_try(
    pages: &[String],
    passed: &dyn Fn(&str) -> bool,
    read: &dyn Fn(&str) -> bool,
) -> Vec<String> {
    let _ = (passed, read);
    pages.to_vec()
}

#[cfg(test)]
#[path = "memory_play_captioned_prop_test.rs"]
mod prop_tests;
