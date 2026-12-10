//! Where what a source with a list of its own read is handed to be
//! kept: the source whose provider read it, and nobody else.
//!
//! The resolver's walks read a provider's listing and its server rows
//! and hand them on without knowing whose they are
//! ([`crate::commands::listing_tags::ListingSink::picked`]); this
//! names the source behind the provider, which keeps them in a memory
//! of its own. A provider with no source behind it, or a source that
//! keeps nothing, keeps nothing. What a source remembers is played at
//! the addresses it remembers, through the pages of the site asked by
//! number that serves each ([`pages_at`]).

use crate::app::AppState;
use crate::commands::listing_picked::Picked;
use crate::offer::SourcesOn;
use crate::scraper::provider::ProviderId;

use super::{hianime, listing_provider, SourceId, ORDER};

/// The source asked through `provider`, when one is.
fn source_of(provider: ProviderId) -> Option<SourceId> {
    ORDER
        .iter()
        .copied()
        .find(|id| listing_provider(*id) == Some(provider))
}

/// Hand `picked`, read of the Kitsu entry `kitsu_id` and heard as
/// `heard` says, to the source whose provider read it.
pub fn learn(
    state: &AppState,
    on: SourcesOn,
    kitsu_id: &str,
    picked: &Picked<'_>,
    heard: Option<crate::commands::listing_tags::Hearing>,
) {
    match source_of(picked.provider) {
        Some(SourceId::Hianime) => {
            hianime::memory::learn(&state.cache_pool, on, kitsu_id, picked, heard);
        }
        Some(SourceId::Megaplay | SourceId::Zokoanime) | None => {}
    }
}

/// Forget what every source remembers of each of the Kitsu entries
/// `kitsu_ids`: their show left the history.
///
/// # Errors
/// Cache write failures.
pub fn forget(state: &AppState, kitsu_ids: &[String]) -> crate::error::Result<()> {
    for kitsu_id in kitsu_ids {
        hianime::memory::forget(&state.cache_pool, kitsu_id)?;
    }
    Ok(())
}

/// Forget what every source remembers of every show: the history was
/// cleared.
///
/// # Errors
/// Cache write failures.
pub fn forget_all(state: &AppState) -> crate::error::Result<()> {
    hianime::memory::forget_all(&state.cache_pool)
}

/// The sites asked by number whose pages can be built here: the ones
/// a remembered address can be played on. Found once, for a question
/// asked of every remembered row.
pub struct Readers(Vec<crate::scraper::direct::DirectSite>);

impl Readers {
    /// The sites whose pages `state` can build.
    #[must_use]
    pub fn of(state: &AppState) -> Self {
        Self(
            ORDER
                .iter()
                .copied()
                .filter(|id| super::clients::pages_for(state, *id).is_some())
                .filter_map(super::clients::direct_site)
                .collect(),
        )
    }

    /// Whether `url` is on the own host of one of these sites.
    #[must_use]
    pub fn read(&self, url: &str) -> bool {
        crate::scraper::direct::DirectSite::of_page(url).is_some_and(|site| self.0.contains(&site))
    }
}

/// The pages of the site asked by number whose own host serves `url`,
/// to play an address a source with a list of its own remembers.
/// `None` for an address on no such site's host, or a site that cannot
/// be built.
#[must_use]
pub fn pages_at(
    state: &AppState,
    url: &str,
) -> Option<std::sync::Arc<dyn crate::sources::by_number::site::Pages>> {
    let site = crate::scraper::direct::DirectSite::of_page(url)?;
    let id = ORDER
        .iter()
        .copied()
        .find(|id| super::clients::direct_site(*id) == Some(site))?;
    super::clients::pages_for(state, id)
}

/// What a test of a source's memory stands in for the sites asked by
/// number, so the test names none of them.
#[cfg(test)]
pub(crate) mod testing {
    use std::sync::Arc;

    use crate::provider_set::ProviderSet;
    use crate::sources::by_number::site::Pages;
    use crate::sources::registry::{clients, ORDER};
    use crate::sources::SourceId;

    /// The sources asked by number, in the order sources are asked in.
    fn numbered() -> Vec<SourceId> {
        ORDER
            .iter()
            .copied()
            .filter(|id| clients::direct_site(*id).is_some())
            .collect()
    }

    /// `path` on the own host of the `n`th source asked by number.
    ///
    /// # Panics
    /// When there is no `n`th such source.
    pub(crate) fn page_on(n: usize, path: &str) -> String {
        let site = clients::direct_site(numbered()[n]).expect("asked by number");
        format!("{}/{path}", site.base())
    }

    /// `providers` with `pages` stood in for every source asked by
    /// number.
    pub(crate) fn standing_in(providers: ProviderSet, pages: &Arc<dyn Pages>) -> ProviderSet {
        numbered()
            .into_iter()
            .fold(providers, |set, id| set.with_site(id, Arc::clone(pages)))
    }
}
