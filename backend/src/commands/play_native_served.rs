//! The resolve's second half for one pick: the version asked for, the
//! appended-extras reading, the episode chain, and the resolved play —
//! split from `play_native_resolve` so a pick made any way is served
//! the same way, and each file stays inside the complexity ratchet's
//! per-file bar.

use crate::commands::progress::ProgressLine;
use crate::scraper::provider::{Provider, ShowKey};

use super::play_native::PickedShow;
use super::play_native_episode::{classify_chain_failure, ChainOutcome};
use super::play_native_merge::former_tags_of;
use super::play_native_numbering::{extra_episode_tags, kitsu_episode_cap, numbering_offset};
use super::play_native_resolve::{NativeError, NativeResolveRequest, NativeResolved};
use super::play_native_transient::{Transients, WalkStage};
use super::play_native_version_modes::resolve_in_any_version;
use crate::error::AniError;

/// How serving one pick ended.
pub(super) enum Served {
    /// The episode resolved.
    Resolved(Box<NativeResolved>),
    /// A failure that ends the walk.
    Stop(NativeError),
    /// The episode chain answered a dead end: the show is there, this
    /// episode is not.
    DeadEnd,
    /// A transient failure on the chain, for the walk to note.
    Transient(NativeError),
}

/// Serve `picked` for `req`: the version asked for first, read by the
/// appended-extras rule, its listings handed on as heard when `begun`,
/// then the episode chain through the version that carries it.
pub(super) async fn serve_pick<P, F>(
    client: &P,
    req: NativeResolveRequest<'_>,
    picked: PickedShow,
    begun: crate::commands::listing_tags::Begun,
    on_progress: &mut F,
) -> Served
where
    P: Provider + ?Sized,
    F: FnMut(ProgressLine) + Send,
{
    // The listing was heard by the pick — before the appended-extras
    // rule's own reads.
    let heard = begun.picked();
    // The version asked for first, so the listing the appended-extras
    // rule reads is the one that plays.
    // A show known by id lists its entry's own episodes, every one: no
    // appended-extras reading applies to its rows.
    let picked = if client.identified().is_some() {
        picked.choose(req.version)
    } else {
        super::play_native_appended::fit_appended(
            picked.choose(req.version),
            req.expected_count,
            req.tail,
        )
        .await
    };
    on_progress(ProgressLine::Matched {
        title: picked.hit.title.clone(),
    });
    // Every version's listing is at hand now, served or not.
    crate::commands::listing_tags::hand_copies(req.heard, client.id(), &picked, heard);
    // The version asked for, or the next that carries the episode in
    // the mode, each read through its own display stamp.
    let (picked, resolved) = resolve_in_any_version(
        client,
        picked,
        req.episode,
        req.stamps_beside,
        req.mode,
        req.quality,
        req.wanted,
    )
    .await;
    let (versions, version) =
        crate::commands::play_native_versions::named_versions(client.id(), &picked);
    let resolved = match resolved {
        Ok(resolved) => resolved,
        Err(ne) => {
            return match classify_chain_failure(ne) {
                ChainOutcome::Stop(ne) => Served::Stop(ne),
                ChainOutcome::DeadEnd => Served::DeadEnd,
                ChainOutcome::Transient(ne) => Served::Transient(ne),
            }
        }
    };
    on_progress(ProgressLine::LinksFetched {
        provider: client.label().into(),
    });
    let other_copies = picked
        .copies()
        .into_iter()
        .filter(|(hit, _)| hit.slug != picked.hit.slug)
        .map(|(hit, episodes)| {
            (
                ShowKey::new(client.id(), hit.slug.clone()).to_string(),
                episodes.to_vec(),
            )
        })
        .collect();
    let episode_cap = kitsu_episode_cap(&picked.episodes);
    let offset = numbering_offset(&picked.episodes);
    let extra_tags = extra_episode_tags(&picked.episodes);
    Served::Resolved(Box::new(NativeResolved {
        slug: ShowKey::new(client.id(), picked.hit.slug).to_string(),
        provider: client.id(),
        title: picked.hit.title,
        master_url: resolved.master_url,
        referer: resolved.referer,
        // Already bounded by the episode step, which the range download
        // shares.
        subtitles: resolved.subtitles,
        episode_cap,
        numbering_offset: offset,
        extra_tags,
        resolved_slot: resolved.slot,
        resolved_tag: resolved.tag,
        versions,
        version,
        former_tags: former_tags_of(&picked.episodes),
        other_copies,
        listing: picked.episodes.clone(),
        unread_past: picked.unread_past,
        heard: Some(heard),
    }))
}

/// [`super::play_native_resolve::resolve_native`] for a client that knows its show by id
/// ([`Provider::identified`]): no search, the show it names is the
/// pick, and the episode is served from it. The episode chain's dead
/// end is the episode's verdict — the show is there, this episode is
/// not — and never the clean miss.
pub(super) async fn resolve_identified<P, F>(
    client: &P,
    req: NativeResolveRequest<'_>,
    hit: crate::scraper::provider::BrowseHit,
    episodes: Vec<crate::scraper::provider::EpisodeRef>,
    on_progress: &mut F,
) -> std::result::Result<NativeResolved, NativeError>
where
    P: Provider + ?Sized,
    F: FnMut(ProgressLine) + Send,
{
    let begun = crate::commands::listing_tags::Begun::now();
    let picked = super::play_native::PickedShow::listed(hit, episodes);
    match serve_pick(client, req, picked, begun, on_progress).await {
        Served::Resolved(resolved) => Ok(*resolved),
        Served::Stop(ne) => Err(ne),
        Served::DeadEnd => Err(NativeError {
            error: AniError::EpisodeUnavailable,
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        }),
        Served::Transient(ne) => {
            let mut transients = Transients::default();
            transients.note_at(WalkStage::Chain, ne.error, client.last_attempt_at());
            Err(transients.verdict().unwrap_or_else(ne_unreachable))
        }
    }
}

/// The transport failure standing in for a transient verdict no
/// failure was noted for — which [`Transients::verdict`] never leaves
/// once one was.
fn ne_unreachable() -> NativeError {
    NativeError {
        error: AniError::Network,
        clean_miss: false,
        failed_at: None,
        refused_by_name: false,
    }
}
