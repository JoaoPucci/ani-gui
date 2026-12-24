//! Forgetting the filings that count a show Kitsu answered gone
//! ([`crate::commands::kitsu_gone`]): every row of who is filed that
//! names it, each listed part's filing, and its own.

use serde::Deserialize;

use crate::cache::meta_cache_delete;

/// Forget what is kept of the filings that count Kitsu's `kitsu_id`,
/// which Kitsu has answered gone: its own on every entry, and on each
/// entry whose kept row of who is filed names it, that row (each
/// part's count and dates) and every part's filing, read from it. The
/// next read of any of them asks afresh. The keys of the parts'
/// filings it took, for [`forget_again`]; `None` when a row did not
/// go.
pub(crate) fn forget(pool: &crate::cache::SqlitePool, kitsu_id: &str) -> Option<Vec<String>> {
    /// A part as a kept owners row lists it.
    #[derive(Deserialize)]
    struct Part {
        id: String,
    }
    /// A kept owners row, as far as who it lists.
    #[derive(Deserialize)]
    struct Listed {
        owners: Vec<Part>,
    }
    let sharing = format!("{}m", crate::cache::families::FOUNDATION_SHARING);
    let rows = crate::cache::meta_cache_entries_prefix(pool, &sharing).ok()?;
    let mut forgot = true;
    let mut taken = Vec::new();
    for (row, body) in rows {
        let mal = row
            .strip_prefix(&sharing)
            .and_then(|m| m.parse::<u32>().ok());
        let listed = serde_json::from_str::<Listed>(&body).ok();
        let (Some(mal), Some(listed)) = (mal, listed) else {
            continue;
        };
        if !listed.owners.iter().any(|part| part.id == kitsu_id) {
            continue;
        }
        for part in &listed.owners {
            let filed = super::key(&part.id, mal);
            forgot &= meta_cache_delete(pool, &filed).is_ok();
            taken.push(filed);
        }
        forgot &= meta_cache_delete(pool, &row).is_ok();
    }
    let own = format!("{}{kitsu_id}:m", crate::cache::families::FOUNDATION_FILING);
    forgot &= crate::cache::meta_cache_delete_prefix(pool, &own).is_ok();
    forgot.then_some(taken)
}

/// Forget the filings that count `kitsu_id` again once Kitsu's answer
/// that it is gone is stored: the parts' filings [`forget`] took,
/// `taken`, whose rows of who is filed it deleted with them, and
/// whatever [`forget`] finds now. A read that wrote one while the
/// answer was being stored looked for an answer it could not see yet,
/// and a filing nothing explains names no part for a reader to judge.
/// A row the cache cannot delete is left for its lifetime.
pub(crate) fn forget_again(pool: &crate::cache::SqlitePool, kitsu_id: &str, taken: &[String]) {
    for filed in taken {
        let _ = meta_cache_delete(pool, filed);
    }
    let _ = forget(pool, kitsu_id);
}
