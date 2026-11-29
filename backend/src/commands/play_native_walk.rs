//! The availability probes' pick walk — the search-and-pick half of
//! the native resolution walk, split from `play_native_resolve` so
//! each file stays inside the complexity ratchet's per-file bar.

use crate::error::AniError;
use crate::scraper::provider::Provider;

use super::play_native::{pick_candidate_titled, PickedShow};
use super::play_native_resolve::NativeError;
use super::play_native_transient::{attempt_at, Transients, WalkStage};
use super::play_native_vouch::Vouched;

/// The walk's pick half, shared with the availability probes and the
/// range download's start: search canonical then fallbacks, pick per
/// pool, and classify the miss — the same alias-recovery,
/// walk-stopping, clean-miss and transient-verdict semantics as
/// [`resolve_native`], without the episode chain: a transient failure
/// is reported as what it was ([`Transients`]), never substituted.
/// Gate admission is the transport's job here exactly as there:
/// callers pass a client whose fetch is gated.
///
/// # Errors
/// [`NativeError`] with `clean_miss` set only for the
/// all-clean-no-match verdict.
pub async fn pick_native_walk<P: Provider + ?Sized>(
    client: &P,
    title: &str,
    alt_titles: &[String],
    expected_count: Option<u32>,
    year: Option<u32>,
    subtype: Option<&str>,
    tail: Option<&dyn super::play_native_appended::TailSource>,
) -> std::result::Result<PickedShow, NativeError> {
    pick_native_walk_heard(
        client,
        title,
        alt_titles,
        expected_count,
        year,
        subtype,
        tail,
        None,
    )
    .await
}

/// [`pick_native_walk`], handing `heard` every version's listing of the
/// pick, stamped with the moment the pick was made — before the
/// appended-extras rule's own reads ([`crate::commands::listing_tags`]).
#[allow(clippy::too_many_arguments)]
pub async fn pick_native_walk_heard<P: Provider + ?Sized>(
    client: &P,
    title: &str,
    alt_titles: &[String],
    expected_count: Option<u32>,
    year: Option<u32>,
    subtype: Option<&str>,
    tail: Option<&dyn super::play_native_appended::TailSource>,
    heard: Option<&dyn crate::commands::listing_tags::ListingSink>,
) -> std::result::Result<PickedShow, NativeError> {
    let entry_titles: Vec<&str> = std::iter::once(title)
        .chain(alt_titles.iter().map(String::as_str))
        .collect();
    let mut transients = Transients::default();
    let mut any_answered_dead_end = false;
    // Which dead ends the pools answered: refusals by name, and
    // candidates whose listings answered not-found.
    let mut any_refused_by_name = false;
    let mut any_dead_listings = false;
    if let Some((hit, episodes)) = client.identified() {
        // Known by id: the show it names is the pick, and no title is
        // searched.
        let hearing = crate::commands::listing_tags::Begun::now().picked();
        let picked = super::play_native_appended::fit_appended(
            PickedShow::listed(hit, episodes),
            expected_count,
            tail,
        )
        .await;
        crate::commands::listing_tags::hand_copies(heard, client.id(), &picked, hearing);
        return Ok(picked);
    }
    for t in std::iter::once(title).chain(alt_titles.iter().map(String::as_str)) {
        match client.search(t).await {
            Ok(hits) => {
                if hits.is_empty() {
                    continue;
                }
                // The pick fetches the candidates' listings from here.
                let begun = crate::commands::listing_tags::Begun::now();
                match pick_candidate_titled(
                    client,
                    &hits,
                    expected_count,
                    t,
                    &entry_titles,
                    year,
                    subtype,
                )
                .await
                {
                    Ok(picked) => {
                        match super::play_native_vouch::vouch(client, &picked).await {
                            Vouched::Yes => {}
                            Vouched::Refused => {
                                any_answered_dead_end = true;
                                any_refused_by_name = true;
                                continue;
                            }
                            Vouched::Stop(e) => {
                                return Err(NativeError {
                                    error: e,
                                    clean_miss: false,
                                    failed_at: None,
                                    refused_by_name: false,
                                });
                            }
                            Vouched::Transient(e) => {
                                transients.note(WalkStage::Pick, e, attempt_at(client));
                                continue;
                            }
                        }
                        let hearing = begun.picked();
                        let picked =
                            super::play_native_appended::fit_appended(picked, expected_count, tail)
                                .await;
                        crate::commands::listing_tags::hand_copies(
                            heard,
                            client.id(),
                            &picked,
                            hearing,
                        );
                        return Ok(picked);
                    }
                    // A rejected pool is a clean verdict about THIS
                    // pool; the next alias may carry the real show.
                    Err(AniError::NoResults) => {}
                    Err(e) if e.is_provider_block() || matches!(e, AniError::GateRefused) => {
                        return Err(NativeError {
                            error: e,
                            clean_miss: false,
                            failed_at: None,
                            refused_by_name: false,
                        });
                    }
                    // Refused on how its hits are named: the answered
                    // dead end, and the walk moves on.
                    Err(AniError::RefusedByName) => {
                        any_answered_dead_end = true;
                        any_refused_by_name = true;
                    }
                    // All-answered-not-found: dead candidates on a
                    // healthy provider; the walk moves on.
                    Err(AniError::Upstream { .. }) => {
                        any_answered_dead_end = true;
                        any_dead_listings = true;
                    }
                    Err(e) => {
                        transients.note(WalkStage::Pick, e, attempt_at(client));
                    }
                }
            }
            Err(AniError::Upstream { status }) => {
                return Err(NativeError {
                    error: AniError::Upstream { status },
                    clean_miss: false,
                    failed_at: None,
                    refused_by_name: false,
                });
            }
            Err(AniError::GateRefused) => {
                return Err(NativeError {
                    error: AniError::GateRefused,
                    clean_miss: false,
                    failed_at: None,
                    refused_by_name: false,
                });
            }
            Err(e) => {
                transients.note(WalkStage::Search, e, attempt_at(client));
            }
        }
    }
    if let Some(ne) = transients.verdict() {
        return Err(ne);
    }
    if any_answered_dead_end {
        // A refusal by name when every dead end was one: the catalogue
        // answered, and lists nothing named for the entry. A dead
        // listing beside it may have been the entry's.
        return Err(NativeError {
            error: AniError::NoResults,
            clean_miss: false,
            failed_at: None,
            refused_by_name: any_refused_by_name && !any_dead_listings,
        });
    }
    Err(NativeError {
        error: AniError::NoResults,
        clean_miss: true,
        failed_at: None,
        refused_by_name: false,
    })
}

#[cfg(test)]
#[path = "play_native_walk_test.rs"]
mod tests;

#[cfg(test)]
#[path = "play_native_walk_fixture_test.rs"]
mod fixture_tests;
