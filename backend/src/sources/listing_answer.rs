//! What a resolve of the released resolver comes to as this source's
//! answer: the row it served, the copy it was served in named on it,
//! and what a failure tells the source's health.

use crate::commands::play_native_resolve::NativeResolved;
use crate::error::AniError;
use crate::scraper::provider::ResolvedStream;
use crate::sources::health::Failure;
use crate::sources::{Cx, EpisodeAsk, Served, SourceError, Survey};

/// What `native`, resolved for `ask`, serves: its stream and the row it
/// matched, which names the copy that served. The released resolve
/// moves on to another copy when the one asked dead-ends, and serves
/// that one in its place: whether the play takes it is the plan's to
/// say ([`crate::offer::plan::taken`]).
pub(super) fn served(native: NativeResolved, ask: &EpisodeAsk) -> Served {
    let listed = listed_row(&native, &ask.episode);
    Served {
        stream: ResolvedStream {
            url: native.master_url,
            referer: native.referer,
            subtitles: native.subtitles,
            read_from: native.read_from,
        },
        length_secs: None,
        audio_languages: Vec::new(),
        listed: Some(listed),
    }
}

/// What the failure `failed` of a request from `cx` tells the source's
/// health: that its site answered (`Some(None)`), how it failed, or
/// nothing. A paced request out of time may never have left the app's
/// own pacing, a request no viewer waits on rests nothing whatever met
/// it, and an answer that settles nothing says nothing.
pub(super) fn told(cx: &Cx, failed: &SourceError) -> Option<Option<Failure>> {
    match failed {
        SourceError::Unreachable(AniError::Timeout) if cx.class.paced() => None,
        // Nobody waits on it ([`crate::sources::health::failure_counts`]).
        SourceError::Unreachable(_) if !crate::sources::health::failure_counts(cx.class) => None,
        SourceError::Unreachable(error) => Some(crate::sources::health::failure_of(error)),
        SourceError::Inconclusive => None,
        _ => Some(None),
    }
}

/// What the failure `failed` of a play from `cx` tells the source's
/// health, `shortened` saying the memory cost the site its answer
/// ([`super::own::memory_cost_the_site`]): as [`told`], except that the
/// site then running out of time says nothing, since it may have
/// answered within the whole budget.
pub(super) fn told_after(
    cx: &Cx,
    failed: &SourceError,
    shortened: bool,
) -> Option<Option<Failure>> {
    if shortened && matches!(failed, SourceError::Unreachable(AniError::Timeout)) {
        return None;
    }
    told(cx, failed)
}

/// What a survey's answer `said`, to a request from `cx`, tells the
/// source's health, `heard` saying whether its site sent anything since
/// the survey asked: that its site answered (`Some(None)`), how it
/// failed, or nothing. A failure of the site's is read as a play's
/// ([`told`]). An answer that settles something is the site's only when
/// it was heard: one read from what was kept asked the site nothing.
/// An answer that settles nothing says nothing.
pub(super) fn surveyed(
    cx: &Cx,
    said: &Result<Survey, SourceError>,
    heard: bool,
) -> Option<Option<Failure>> {
    match said {
        Err(failed @ SourceError::Unreachable(_)) => told(cx, failed),
        Err(SourceError::Inconclusive) => None,
        _ => heard.then_some(None),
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
