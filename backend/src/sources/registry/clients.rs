//! The client each provider is asked through.
//!
//! The one place a provider's id becomes the client that reads its
//! site, so it sits with the registry, which is where a source is
//! named. The resolver's walks reach it through
//! [`crate::commands::providers`], which re-exports it.

use crate::app::AppState;
use crate::error::{AniError, Result};
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::{Provider, ProviderId};

/// The production client for `provider`: the curl-impersonate
/// transport resolved through the bundled directory then PATH,
/// pointed at the site (or the origin the state's provider set points
/// it at, in tests), with every request admitted through the
/// provider's own gate at `priority` — the walk fans out into
/// candidate probes and the episode chain, and each of those is a
/// provider request the pacing contract covers, not just the search.
///
/// # Errors
/// [`AniError::Network`] when no curl binary resolves at all — the
/// host cannot reach any provider by any transport.
pub fn client_for<'a>(
    state: &'a AppState,
    provider: ProviderId,
    priority: ScrapePriority,
) -> Result<Box<dyn Provider + 'a>> {
    #[cfg(test)]
    if let Some(table) = state.providers.stub(provider) {
        return Ok(Box::new(crate::scraper::table_provider::Gated::new(
            table,
            Some(state.providers.gate(provider)),
            priority,
        )));
    }
    let path_env = std::env::var("PATH").unwrap_or_default();
    let fetch = crate::scraper::fetch::CurlImpersonateFetch::resolve(
        state.bundled_bin.as_deref(),
        &path_env,
    )
    .ok_or_else(|| {
        tracing::error!("no curl binary found for the provider transport");
        AniError::Network
    })?;
    let fetch = crate::scraper::gated::GatedFetch::new(
        fetch,
        Some(state.providers.gate(provider)),
        priority,
    );
    let origin = state.providers.origin(provider);
    Ok(match provider {
        ProviderId::Hianime => match origin {
            Some(base) => Box::new(crate::scraper::hianime::HianimeClient::with_base(
                fetch, base,
            )),
            None => Box::new(crate::scraper::hianime::HianimeClient::new(fetch)),
        },
        // A test-only provider is nobody's site: it answers from the
        // table a test registered, or not at all.
        #[cfg(test)]
        ProviderId::TestA | ProviderId::TestB => return Err(AniError::Network),
    })
}

/// The pages the source `id`, asked by number, reads: its own site's,
/// through the curl-impersonate transport resolved through the
/// bundled directory then PATH. `None` for a source with a list of
/// its own, and when no curl binary resolves.
///
/// No gate stands in front of the transport: a card's requests go
/// through its site's pacer for cards, which the registry wraps
/// around these pages ([`crate::sources::by_number::pacer`]), and a
/// play, a show page's check and the walk of how far a source goes
/// ask the site directly. A test build asks the site a test stood in
/// for the source, and builds none where it stood none in.
#[must_use]
pub fn pages_for(
    state: &AppState,
    id: crate::sources::SourceId,
) -> Option<std::sync::Arc<dyn crate::sources::by_number::site::Pages>> {
    #[cfg(test)]
    {
        state.providers.site(id)
    }
    #[cfg(not(test))]
    {
        use crate::scraper::direct::DirectClient;
        let site = direct_site(id)?;
        let path_env = std::env::var("PATH").unwrap_or_default();
        let fetch = crate::scraper::fetch::CurlImpersonateFetch::resolve(
            state.bundled_bin.as_deref(),
            &path_env,
        )?;
        // A test run's stand-in for the site, when it stood one in
        // (`super::stand_in`); the site's own origin otherwise.
        Some(std::sync::Arc::new(match state.providers.site_origin(id) {
            Some(base) => DirectClient::at(fetch, site, base),
            None => DirectClient::new(fetch, site),
        }))
    }
}

/// The site whose pages the source `id` reads when it is asked by
/// number, or `None` for a source with a list of its own.
#[must_use]
pub const fn direct_site(
    id: crate::sources::SourceId,
) -> Option<crate::scraper::direct::DirectSite> {
    use crate::scraper::direct::DirectSite;
    use crate::sources::SourceId;
    match id {
        SourceId::Megaplay => Some(DirectSite::Megaplay),
        SourceId::Zokoanime => Some(DirectSite::Zokoanime),
        SourceId::Hianime => None,
    }
}
