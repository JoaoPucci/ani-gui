//! Reverse mappings the picker before stored: not read.
//!
//! A play stores which Kitsu entry its show key was picked for. 0.19.0
//! read "Show 2八号" as naming 28 — the 2 glued to the kanji's 8 — and
//! could take "Show 28号"'s listing for it, storing that listing's key
//! as the entry's; the picker now reads no number there and refuses the
//! listing. Every surface that resolves a history row trusts the
//! mapping, so a row from before would keep steering the other show to
//! the entry's page; it is not read, and the next play stores a fresh
//! one.

use super::*;

#[test]
fn a_mapping_the_picker_before_stored_is_not_read() {
    let s = super::title_match_tests::state();
    crate::cache::meta_cache_put(
        &s.cache_pool,
        "allmanga2kitsu:v10:hianime:show-28-gou-1",
        "777",
        86_400,
    )
    .expect("put");
    assert_eq!(
        allmanga_kitsu_get(&s, "hianime:show-28-gou-1").expect("get"),
        None
    );
}
