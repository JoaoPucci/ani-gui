//! What a resolve of the released resolver comes to as this source's
//! answer: the row it served, held to the copy the ask named, and what
//! a failure tells the source's health.

use crate::commands::play_native_resolve::NativeResolved;
use crate::commands::play_native_versions::VersionKind;
use crate::error::AniError;
use crate::scraper::provider::ResolvedStream;
use crate::sources::health::Failure;
use crate::sources::{Cx, EpisodeAsk, Served, SourceError};

/// What `native`, resolved for `ask`, serves: its stream and the row it
/// matched, unless another copy served in place of the one named, which
/// the copy named does not have.
pub(super) fn served(native: NativeResolved, ask: &EpisodeAsk) -> Result<Served, SourceError> {
    if !the_copy_asked(ask.version.as_deref(), native.version) {
        return Err(SourceError::NoSuchEpisode);
    }
    let listed = listed_row(&native, &ask.episode);
    Ok(Served {
        stream: ResolvedStream {
            url: native.master_url,
            referer: native.referer,
            subtitles: native.subtitles,
        },
        length_secs: None,
        audio_languages: Vec::new(),
        listed: Some(listed),
    })
}

/// What the failure `failed` of a request from `cx` tells the source's
/// health: that its site answered (`Some(None)`), how it failed, or
/// nothing. A paced request out of time may never have left the app's
/// own pacing, and an answer that settles nothing says nothing.
pub(super) fn told(cx: &Cx, failed: &SourceError) -> Option<Option<Failure>> {
    match failed {
        SourceError::Unreachable(AniError::Timeout) if cx.class.paced() => None,
        SourceError::Unreachable(error) => Some(crate::sources::health::failure_of(error)),
        SourceError::Inconclusive => None,
        _ => Some(None),
    }
}

/// The row `native` resolved the episode asked as `requested` to: the
/// show's title on this source, the episode as the released play
/// records it, the number an earlier version gave it, and whether it
/// sits past a count no reading reached. The first three are the names
/// the released download files it by
/// ([`crate::commands::download_place::episode_place`]).
pub(super) fn listed_row(
    native: &crate::commands::play_native_resolve::NativeResolved,
    requested: &str,
) -> crate::sources::contract::ListedRow {
    crate::sources::contract::ListedRow {
        title: native.title.clone(),
        episode: crate::commands::play_native_record::matched_episode(native, requested),
        former: crate::commands::play_native_merge::former_number(native),
        unverified: crate::commands::play_native_appended::past_an_unread_count(
            native.unread_past,
            native.resolved_slot,
        ),
        copy: native.version,
    }
}

/// Whether the copy `played` answers an ask for the copy `asked`
/// names: any copy answers an ask naming none, and only the copy named
/// answers one that names it. The released resolve moves on to another
/// copy when the one asked dead-ends, and serves that one in its place.
pub(super) fn the_copy_asked(asked: Option<&str>, played: Option<VersionKind>) -> bool {
    asked.is_none_or(|label| played.is_some_and(|kind| kind.as_str() == label))
}
