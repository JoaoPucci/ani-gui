//! The released check and resolve, read as one source's word: the
//! question put to the check, what its answer comes to, and what a
//! failed resolve comes to.

use crate::commands::availability::{AvailabilityArgs, AvailabilityResponse, UnsettledReason};
use crate::commands::play_native_resolve::NativeError;
use crate::commands::play_native_versions::VersionKind;
use crate::error::AniError;
use crate::scraper::gate::ScrapePriority;
use crate::scraper::provider::ProviderId;
use crate::sources::{Audio, Ceiling, Cx, RequestClass, ShowQuery, SourceError, Survey, Version};

/// The priority the resolver's gate gives a request of `class`: a
/// card's check is paced behind everything a viewer waits on.
pub(super) const fn priority(class: RequestClass) -> ScrapePriority {
    match class {
        RequestClass::CardCheck => ScrapePriority::Background,
        RequestClass::ViewerPlay
        | RequestClass::Preparing
        | RequestClass::ShowPage
        | RequestClass::Recheck => ScrapePriority::Interactive,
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
    }
}

/// The Kitsu entry `show` is, when it names one. The released check
/// and resolve keep what they learn by it, and keep nothing for a
/// show that names none.
pub(super) fn entry(show: &ShowQuery) -> Option<&str> {
    Some(show.kitsu_id.as_str()).filter(|id| !id.is_empty())
}

/// The released check's question for `show` in `audio`.
///
/// The check sets how long it keeps its answer by the show's status,
/// which is Kitsu's own word when the show comes with it. For a show
/// handed over with none the ceiling stands in: a counted show is
/// finished, a hinted one is on air, and one with neither is kept the
/// shorter time, as a show of unknown status is.
pub(super) fn question(
    cx: &Cx,
    show: &ShowQuery,
    audio: Audio,
    ceiling: Ceiling,
) -> AvailabilityArgs {
    let by_ceiling = match ceiling {
        Ceiling::Count(_) => Some("finished"),
        Ceiling::Hint(_) => Some("current"),
        Ceiling::Unknown => None,
    };
    let status = show
        .status
        .clone()
        .or_else(|| by_ceiling.map(str::to_string));
    AvailabilityArgs {
        title: show.title.clone(),
        mode: audio.mode().to_string(),
        alt_titles: show.aliases.clone(),
        episode_count: show.episode_count,
        year: show.year,
        subtype: show.subtype.clone(),
        kitsu_id: entry(show).map(str::to_string),
        status,
        background: matches!(priority(cx.class), ScrapePriority::Background),
        bypass_cache: !cx.class.kept_answers(),
    }
}

/// What an answer of the released check comes to as the word of the
/// source asked through `provider`.
///
/// # Errors
/// [`SourceError::NothingNamed`] for a refusal by name,
/// [`SourceError::Inconclusive`] for any other answer that is no
/// verdict and for a verdict that is another provider's or nobody's,
/// [`SourceError::NotCarried`] for a "no".
pub(super) fn read(
    answer: &AvailabilityResponse,
    provider: ProviderId,
) -> Result<Survey, SourceError> {
    match answer.unsettled {
        Some(UnsettledReason::Refused) => return Err(SourceError::NothingNamed),
        Some(_) => return Err(SourceError::Inconclusive),
        None => {}
    }
    if answer.provider != Some(provider) {
        return Err(SourceError::Inconclusive);
    }
    if !answer.available {
        return Err(SourceError::NotCarried);
    }
    Ok(Survey {
        // A count taken off the search hit runs high for a show with
        // half episodes: it is no reading of the listing.
        reach: answer
            .episode_count
            .filter(|_| !answer.episode_count_approximate),
        extras: answer.extra_episodes.clone(),
        versions: answer
            .versions
            .iter()
            .map(|version| Version {
                label: version.kind.as_str().to_string(),
                key: version.show_key.clone(),
                in_audio: version.has_mode,
            })
            .collect(),
    })
}

/// The copy a label names, as the resolver knows copies.
pub(super) fn kind_named(label: &str) -> Option<VersionKind> {
    [VersionKind::Standard, VersionKind::Uncensored]
        .into_iter()
        .find(|kind| kind.as_str() == label)
}

/// Whether the copy `played` answers an ask for the copy `asked`
/// names: any copy answers an ask naming none, and only the copy named
/// answers one that names it. The released resolve moves on to another
/// copy when the one asked dead-ends, and serves that one in its place.
pub(super) fn the_copy_asked(asked: Option<&str>, played: Option<VersionKind>) -> bool {
    asked.is_none_or(|label| played.is_some_and(|kind| kind.as_str() == label))
}

/// What a failed resolve comes to.
pub(super) fn failure(failed: NativeError) -> SourceError {
    match failed.error {
        _ if failed.refused_by_name => SourceError::NothingNamed,
        AniError::EpisodeUnavailable => SourceError::NoSuchEpisode,
        AniError::NoResults if failed.clean_miss => SourceError::NotCarried,
        AniError::NoResults => SourceError::Inconclusive,
        error => unanswered(error),
    }
}

/// What a question that got no answer comes to. The source's own
/// failure is one of the kinds named here: its site did not answer
/// (the network, its name not resolving, a request out of time),
/// refused the client (a 403, a 429, any 5xx status, a limit, by the
/// error's own [`AniError::is_provider_block`]), answered with a page
/// that is not the one asked for, or a host the episode's chain
/// asked did not serve the episode. The released breaker reads the
/// statuses the same way.
///
/// Every other failure says nothing of the source. Some are the
/// app's, with the site never heard: its gate refusing to send, its
/// cache, its disk, its configuration, a request it would not make.
/// Others are the site answering: a status about the one thing asked
/// for (a 404, a 410) or rejecting the one request (a 400). A
/// download's transfer running past its ceiling says nothing
/// either: no check and no resolve raises it. A kind of failure
/// added later says nothing until it is named here, so a new one
/// cannot count against a source's health by default.
///
/// The network's kind is the one that cannot be told apart: the app
/// failing to start its own transport reads as the site not
/// answering, and is counted as that.
pub(super) fn unanswered(error: AniError) -> SourceError {
    let theirs = error.is_provider_block()
        || matches!(
            error,
            AniError::Network
                | AniError::DnsFailed { .. }
                | AniError::Timeout
                | AniError::ParseFailed { .. }
                | AniError::StreamServerFailed { .. }
        );
    if theirs {
        SourceError::Unreachable(error)
    } else {
        SourceError::Inconclusive
    }
}

/// `work`, unless `first` is set and by then nothing was `heard`: then
/// `None`, and `work` is dropped.
pub(super) async fn first_answer_within<F: std::future::Future>(
    work: F,
    first: Option<std::time::Duration>,
    heard: impl Fn() -> bool,
) -> Option<F::Output> {
    let Some(first) = first else {
        return Some(work.await);
    };
    tokio::pin!(work);
    tokio::select! {
        out = &mut work => return Some(out),
        () = tokio::time::sleep(first) => {}
    }
    if !heard() {
        return None;
    }
    Some(work.await)
}
