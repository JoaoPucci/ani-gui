//! Which provider a walk runs against, and what happens when it
//! cannot: the failover orchestrator.
//!
//! A walk — the play resolve, the availability probe, the download's
//! pick — is written for any [`Provider`]. This module decides which
//! one it runs against: the providers in order, moving to the next
//! only when the current one was unreachable, refusing, or broken,
//! never when it answered. Every attempt is bounded and attributed:
//! the primary gets [`PRIMARY_ATTEMPT_BUDGET`] so a stalled outage
//! cannot spend the whole deadline before the fallback is asked, and
//! each attempt's outcome lands on its own provider's breaker.

use std::time::Duration;

use crate::app::AppState;
use crate::commands::play_native_outcome::breaker_outcome;
use crate::commands::play_native_resolve::{
    resolve_native, NativeError, NativeResolveRequest, NativeResolved, RESOLVE_DEADLINE,
};
use crate::commands::progress::ProgressLine;
use crate::error::AniError;
use crate::scraper::gate::{ScrapePriority, ScraperGate};
use crate::scraper::provider::{Provider, ProviderId};

/// The budget a provider gets when another remains behind it. Well
/// under the resolve deadline, so the fallback still has most of it.
pub const PRIMARY_ATTEMPT_BUDGET: Duration = Duration::from_secs(20);

/// One walk, shaped for whichever provider it is run against.
#[async_trait::async_trait]
pub trait Attempt: Send {
    /// What the walk produces.
    type Output: Send;

    /// Run the walk against `provider`.
    ///
    /// # Errors
    /// The walk's own verdicts, as [`NativeError`].
    async fn run(&mut self, provider: &dyn Provider) -> Result<Self::Output, NativeError>;

    /// The walk is about to return a miss, and `provider` is the one
    /// whose miss it is — not necessarily the last one asked: a
    /// skipped provider's half-open trial that fails leaves the saved
    /// miss standing, and the saved miss keeps its author.
    fn missed_by(&mut self, provider: ProviderId);

    /// Whether an output is a negative answer — the probe's "found,
    /// without the requested mode" — which the walk treats as a
    /// verdict, owed the skipped providers' trial as a miss is,
    /// rather than as the answer it was walking for. False for a
    /// walk whose outputs are all answers.
    fn is_negative(_output: &Self::Output) -> bool {
        false
    }

    /// Whether an output is inconclusive — the probe's "found, and
    /// no sampled row answered for the mode" — which says nothing
    /// either way: the walk moves on from it to the next provider,
    /// holding the unknown verdict it leaves, which an answer that
    /// is not negative replaces and no negative does. False for a
    /// walk whose outputs are all answers.
    fn is_inconclusive(_output: &Self::Output) -> bool {
        false
    }
}

/// What an attempt produced, who produced it, and the client that
/// did — a caller that continues the walk (a ranged download
/// resolving its episodes) continues against the same provider.
pub struct Attempted<'a, T> {
    /// The provider that answered.
    pub provider: ProviderId,
    /// The walk's output.
    pub value: T,
    /// The client the answer came from.
    pub client: Box<dyn Provider + 'a>,
    /// Whether the answer came from the rest of the order while the
    /// provider a positive row remembers had not denied the show —
    /// unreachable (skipped for refusing, or failed over, and not
    /// heard from since), or heard from with an episode dead end
    /// that found the show. An absence in such an answer proves
    /// nothing about the show that provider listed: it is the
    /// verdict the caller sees, not one to persist over the row.
    /// False when nothing was remembered, and when the remembered
    /// provider answered for itself or missed cleanly.
    pub past_undenied_affinity: bool,
}

impl<T: std::fmt::Debug> std::fmt::Debug for Attempted<'_, T> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Attempted")
            .field("provider", &self.provider)
            .field("value", &self.value)
            .field("past_undenied_affinity", &self.past_undenied_affinity)
            .finish_non_exhaustive()
    }
}

/// Whether a failed attempt is the provider being unreachable,
/// refusing, or broken — the shapes that send the walk to the next
/// provider — as opposed to an answer. A parse failure is the site
/// having changed shape: broken, not answering. A stream server that
/// did not serve stands for the transport and parse failures of an
/// episode's chain, which failed over under their own names: the
/// provider found the show and could not serve it, and another may.
/// A host whose name did not resolve is unreachable like a dropped
/// connection; the walk moves on, and when nobody answers the
/// verdict it surfaces carries the host.
#[must_use]
pub fn fails_over(error: &AniError) -> bool {
    matches!(
        error,
        AniError::Network
            | AniError::DnsFailed { .. }
            | AniError::Timeout
            | AniError::GateRefused
            | AniError::RateLimited { .. }
            | AniError::ParseFailed { .. }
            | AniError::StreamServerFailed { .. }
    ) || error.is_provider_block()
}

/// Run `attempt` against the providers of `configured` — the state's
/// order, which the availability cache's read rule ranks by — until
/// one answers, starting from `remembered` when it is listed.
///
/// A provider that is refusing — its breaker open, or an advertised
/// rate-limit window still running — is skipped while another
/// remains; the last is always tried. Skipping a pausing provider is
/// the same call for both priorities: an interactive attempt would
/// only be told to come back later, and a background one would wait
/// inside the gate for the window, its attempt budget spent before
/// the fallback is asked. Every attempt but the last is bounded by
/// `attempt_budget`, and all of them together by `total_budget`. Each
/// attempt's outcome is recorded on its provider's gate, timestamped
/// with the instant that observed it. A miss is reported as the
/// provider gave it, a clean miss included: whose verdict it is, and
/// while whom it may be served, is the availability cache's rule,
/// which names the provider on the row.
///
/// `remembered` names the provider a positive availability row put
/// first. Its own negative — an answered miss, or a negative answer
/// ([`Attempt::is_negative`]) — is not the walk's verdict: the row
/// proves the show and its mode at the show's level, not that every
/// episode has an embed, and the mode it listed may be carried by
/// another provider today, so the walk goes on to the rest of the
/// order. What the rest answers then stands against the set-aside
/// negative by rank ([`firmer_negative`]): a negative that found
/// the show — an episode dead end, or a show found without the mode
/// — outranks a clean catalogue miss from another provider, which
/// would otherwise persist as that provider's negative over a show
/// the remembered one carries — except that an absence and a clean
/// miss both deny the show for the mode asked and both persist, so
/// they are peers; negatives of equal rank keep the one
/// whose provider stands earliest in the configured order — a
/// negative row is served only while every provider ahead of its own
/// is refusing, so that is the row the read rule can serve; and the
/// set-aside negative stands, as given, when the rest were
/// unreachable. While the remembered provider is unreachable —
/// skipped for refusing and not heard from since, or failed over —
/// a clean miss from the rest says nothing about the show that
/// provider listed, and neither does the title's absence from the
/// catalogue: what surfaces is the remembered provider's
/// unavailability — the error that took it out of the walk, or the
/// gate's refusal when it was skipped and never asked — attributed
/// to nobody, and no negative outlives the remembered provider's
/// recovery. Heard from with an episode dead end, it has not denied
/// the show either, and its dead end outranks the rest's clean miss.
/// An answer from the rest past an unreachable or undenied
/// remembered provider has the same
/// standing and says so ([`Attempted::past_undenied_affinity`]), so
/// an absence it carries — a show found without the requested mode
/// — is the caller's to surface and not to persist either.
///
/// On an interactive walk the gate admits a click through an open
/// breaker as its half-open trial, so the skip is only the fast
/// path: when the walk's verdict is negative — every provider that
/// was tried answered a miss or was unreachable, or the one that
/// answered gave a negative answer ([`Attempt::is_negative`]) — the
/// skipped ones are asked before it surfaces. A skipped provider
/// may have recovered: an answer that is not negative is then the
/// walk's, and its own negative answer or miss replaces the verdict,
/// author and all, by the same rank as between any two negatives —
/// the provider earliest in the configured order among equals —
/// while one still unreachable leaves it standing. Background
/// traffic keeps the skip.
///
/// An inconclusive answer ([`Attempt::is_inconclusive`]) found the
/// show and said nothing about the mode: the walk moves on from it
/// to the next provider, holding the unknown verdict it leaves. An
/// answer that is not negative replaces it; no negative does — a
/// clean miss or an absence from another provider says nothing
/// about the mode where this one found the show, and persisted it
/// would hide a title this one carries — so the unknown verdict
/// outranks every negative, in either order and through the
/// skipped providers' trial, and surfaces as a miss that is not
/// clean, attributed to nobody.
///
/// # Errors
/// The first answer that is not a failover — a miss — or, when no
/// provider answered, the first unreachable error: the primary's
/// when it was tried; the unknown verdict an inconclusive answer
/// leaves; or, for a clean miss reached past a remembered provider
/// that was not heard from, that provider's unavailability.
#[allow(clippy::too_many_arguments)]
pub async fn with_failover<'c, 'g, A, C, G>(
    configured: &[ProviderId],
    remembered: Option<ProviderId>,
    priority: ScrapePriority,
    total_budget: Duration,
    attempt_budget: Duration,
    mut client_for: C,
    gate_of: G,
    attempt: &mut A,
) -> Result<Attempted<'c, A::Output>, NativeError>
where
    A: Attempt,
    C: FnMut(ProviderId) -> crate::error::Result<Box<dyn Provider + 'c>>,
    G: Fn(ProviderId) -> &'g ScraperGate,
{
    let overall = tokio::time::Instant::now();
    let order = order_with_affinity(configured, remembered);
    let remembered = remembered.filter(|r| configured.contains(r));
    let mut walk = Walk {
        configured,
        first_unreachable: None,
        any_unreachable: false,
        skipped: Vec::new(),
        remembered,
        remembered_undenied: false,
    };
    let mut set_aside: Option<Negative<'c, A::Output>> = None;
    let count = order.len();
    for (i, &provider) in order.iter().enumerate() {
        let last = i + 1 == count;
        if !last && gate_of(provider).is_refusing() {
            walk.any_unreachable = true;
            walk.skipped.push(provider);
            walk.remembered_undenied |= walk.remembered == Some(provider);
            continue;
        }
        // The skipped providers are owed their trial on an interactive
        // walk, so an attempt budget stays in reserve for each of them;
        // a background walk never retries and reserves nothing.
        let owed = trials_owed(priority, walk.skipped.len());
        let Some(budget) = walk_budget(overall, total_budget, attempt_budget, last, owed) else {
            break;
        };
        match try_provider(
            provider,
            budget,
            priority,
            &mut client_for,
            &gate_of,
            attempt,
            &mut walk,
        )
        .await
        {
            Tried::Answered(answer) if !A::is_negative(&answer.value) => return Ok(answer),
            Tried::Answered(answer) => {
                let negative = Negative::Answer(answer);
                if i == 0 && remembered == Some(provider) {
                    set_aside = Some(negative);
                    continue;
                }
                return retry_skipped(
                    against_set_aside(set_aside.take(), negative, walk.configured),
                    overall,
                    total_budget,
                    attempt_budget,
                    priority,
                    &mut client_for,
                    &gate_of,
                    attempt,
                    &mut walk,
                )
                .await;
            }
            Tried::FailedOver => {}
            Tried::Inconclusive(by) => {
                // Held, not surfaced: the rest of the order may still
                // answer, and only an answer that is not negative
                // replaces what this one left.
                set_aside = Some(against_set_aside(
                    set_aside.take(),
                    Negative::Unknown(Some(by)),
                    walk.configured,
                ));
            }
            Tried::Missed(miss, by) => {
                let negative = Negative::Miss(miss, Some(by));
                if i == 0 && remembered == Some(provider) {
                    set_aside = Some(negative);
                    continue;
                }
                return retry_skipped(
                    against_set_aside(set_aside.take(), negative, walk.configured),
                    overall,
                    total_budget,
                    attempt_budget,
                    priority,
                    &mut client_for,
                    &gate_of,
                    attempt,
                    &mut walk,
                )
                .await;
            }
        }
    }
    // Nothing answered: the remembered provider's negative set aside,
    // the unknown verdict an inconclusive answer left, or the first
    // unreachable error. Either way the skipped providers get their
    // trial before it surfaces.
    let verdict = set_aside
        .or_else(|| {
            walk.first_unreachable
                .take()
                .map(|e| Negative::Miss(e, None))
        })
        .unwrap_or(Negative::Miss(
            NativeError {
                error: AniError::Network,
                clean_miss: false,
                failed_at: None,
                refused_by_name: false,
            },
            None,
        ));
    retry_skipped(
        verdict,
        overall,
        total_budget,
        attempt_budget,
        priority,
        &mut client_for,
        &gate_of,
        attempt,
        &mut walk,
    )
    .await
}

/// What a walk has learned so far.
struct Walk<'o> {
    /// The configured order, which negatives of equal rank are ranked
    /// by ([`firmer_negative`]).
    configured: &'o [ProviderId],
    /// The first unreachable error, to surface when nobody answers
    /// and nothing was held.
    first_unreachable: Option<NativeError>,
    /// Whether any provider so far was unreachable, refusing, broken
    /// or skipped.
    any_unreachable: bool,
    /// The providers skipped for refusing — an open breaker or a
    /// running pause — in order.
    skipped: Vec<ProviderId>,
    /// The provider a positive availability row put first, if any.
    remembered: Option<ProviderId>,
    /// Whether the remembered provider has not denied the show: it
    /// was skipped or failed over and has not answered since, it
    /// answered an episode dead end that found the show, or it found
    /// the show and said nothing about the mode. While so, a
    /// clean miss from the rest proves nothing about the row it
    /// stands behind. Cleared by its own answer or its own clean
    /// miss, which is a denial.
    remembered_undenied: bool,
}

/// Whether a miss is displaced by the remembered provider's
/// unavailability: a clean miss reached while that provider was not
/// heard from — skipped for refusing, or failed over — says nothing
/// about the show the row's provider listed, and neither would the
/// title's absence from the catalogue; any other miss is the walk's
/// verdict as given.
fn miss_past_affinity(remembered_undenied: bool, miss: &NativeError) -> bool {
    miss.clean_miss && remembered_undenied
}

/// The remembered provider's unavailability, as the walk surfaces it
/// in place of a miss past it: the error that took the provider out
/// of the walk, untouched, or the gate's refusal when none was saved
/// because the provider was skipped and never asked. Attributed to
/// nobody, and nothing persists.
fn unavailability(unreachable: Option<NativeError>) -> NativeError {
    unreachable.unwrap_or(NativeError {
        error: AniError::GateRefused,
        clean_miss: false,
        failed_at: None,
        refused_by_name: false,
    })
}

/// How one attempt ended: an answer, a failover — the provider
/// unreachable, refusing or broken — an inconclusive answer the walk
/// moves on from holding the unknown verdict it leaves, or a miss
/// with the provider whose miss it is.
enum Tried<'c, T> {
    Answered(Attempted<'c, T>),
    FailedOver,
    Inconclusive(ProviderId),
    Missed(NativeError, ProviderId),
}

/// A negative verdict the walk is about to surface: an answer that
/// carries one ([`Attempt::is_negative`]), a miss — or the error
/// standing in for one when nobody answered — with the provider
/// whose miss it is, when known, or the unknown verdict an
/// inconclusive answer left ([`Attempt::is_inconclusive`]), with the
/// provider that gave it.
enum Negative<'c, T> {
    Answer(Attempted<'c, T>),
    Miss(NativeError, Option<ProviderId>),
    Unknown(Option<ProviderId>),
}

impl<T> Negative<'_, T> {
    /// Whether the negative is an answered dead end that is no refusal
    /// by name: candidates whose listings answered not-found, which
    /// may have been the show.
    fn unrefused_dead_end(&self) -> bool {
        matches!(self, Self::Miss(ne, _)
            if !ne.clean_miss && matches!(ne.error, AniError::NoResults) && !ne.refused_by_name)
    }

    /// The negative, its refusal by name withdrawn when `withdrawn`.
    fn refusal_unless(mut self, withdrawn: bool) -> Self {
        if let Self::Miss(ne, _) = &mut self {
            ne.refused_by_name &= !withdrawn;
        }
        self
    }

    /// Whether the negative found the show: a negative answer is a
    /// show found without the requested mode, the unknown verdict
    /// is a show found with nothing said about the mode, the episode
    /// verdict names the episode a provider that found the show does
    /// not carry, and a non-blocking upstream status the episode
    /// chain answered — the host rejecting this request — came from
    /// inside a show the walk had picked, and says nothing about the
    /// show's absence. A title miss did not find it — not the clean
    /// one, and not the answered dead end on stale candidates whose
    /// episode lists were gone, which is not clean and is not the
    /// show either — and an unreachable provider's error standing in
    /// for a miss says nothing, a blocking status included.
    fn found_the_show(&self) -> bool {
        match self {
            Self::Answer(_) | Self::Unknown(_) => true,
            Self::Miss(ne, _) => {
                matches!(ne.error, AniError::EpisodeUnavailable)
                    || (matches!(ne.error, AniError::Upstream { .. })
                        && !ne.error.is_provider_block())
            }
        }
    }

    /// Whether the negative is a title miss — the catalogue searched
    /// and the show not found, whether cleanly or through candidates
    /// that were dead ends.
    fn is_title_miss(&self) -> bool {
        matches!(self, Self::Miss(ne, _) if matches!(ne.error, AniError::NoResults))
    }

    /// Whether the negative is a clean catalogue miss — the title miss
    /// that persists.
    fn is_clean_miss(&self) -> bool {
        matches!(self, Self::Miss(ne, _) if ne.clean_miss)
    }

    /// Whether the negative is the unknown verdict.
    fn is_unknown(&self) -> bool {
        matches!(self, Self::Unknown(_))
    }

    /// Whether the negative is a negative answer — a show found
    /// without the requested mode.
    fn is_answer(&self) -> bool {
        matches!(self, Self::Answer(_))
    }

    /// The provider whose negative it is, when known.
    fn provider(&self) -> Option<ProviderId> {
        match self {
            Self::Answer(a) => Some(a.provider),
            Self::Miss(_, by) | Self::Unknown(by) => *by,
        }
    }
}

/// Where a negative's provider stands in the configured order, with
/// a negative nobody gave behind every provider.
fn configured_position(configured: &[ProviderId], by: Option<ProviderId>) -> usize {
    by.and_then(|p| configured.iter().position(|c| *c == p))
        .unwrap_or(usize::MAX)
}

/// Whether an earlier negative outranks a later one: the earlier is
/// the unknown verdict and the later is not — the provider that
/// gave it found the show and said nothing about the mode, which no
/// negative from elsewhere unsays — or the earlier found the show
/// and the later is a title miss, clean or not. The show was found,
/// so a miss from another catalogue may not become the verdict the
/// caller sees or persists over it — except that an absence and a
/// clean miss both deny the show for the mode asked and both
/// persist, so they are peers, and the configured order decides
/// whose row it is ([`firmer_negative`]); an absence still outranks
/// a title miss that is not clean, which persists nothing.
fn negative_outranks<T>(earlier: &Negative<'_, T>, later: &Negative<'_, T>) -> bool {
    (earlier.is_unknown() && !later.is_unknown())
        || (earlier.found_the_show()
            && later.is_title_miss()
            && !(earlier.is_answer() && later.is_clean_miss()))
}

/// The negative that stands of two, with its author, so the provider
/// travels with the verdict that is kept: the one that outranks the
/// other ([`negative_outranks`]), and among negatives of equal rank
/// the one whose provider stands earliest in the configured order —
/// a negative row is served only while every provider ahead of its
/// own is refusing, so that is the row the read rule can serve — the
/// later when neither stands ahead of the other.
fn firmer_negative<'c, T>(
    earlier: Negative<'c, T>,
    later: Negative<'c, T>,
    configured: &[ProviderId],
) -> Negative<'c, T> {
    // A refusal by name stands only where nothing else may be the show:
    // the other provider's dead end on dead listings may have been it,
    // whichever of the two is kept.
    let unrefused = earlier.unrefused_dead_end() || later.unrefused_dead_end();
    firmest(earlier, later, configured).refusal_unless(unrefused)
}

/// [`firmer_negative`]'s choice of the two, as it stands.
fn firmest<'c, T>(
    earlier: Negative<'c, T>,
    later: Negative<'c, T>,
    configured: &[ProviderId],
) -> Negative<'c, T> {
    if negative_outranks(&earlier, &later) {
        return earlier;
    }
    if negative_outranks(&later, &earlier) {
        return later;
    }
    if configured_position(configured, earlier.provider())
        < configured_position(configured, later.provider())
    {
        earlier
    } else {
        later
    }
}

/// A negative the walk reached, against the remembered provider's
/// set-aside one when there is one: the two stand against each
/// other by rank, not by order.
fn against_set_aside<'c, T>(
    set_aside: Option<Negative<'c, T>>,
    later: Negative<'c, T>,
    configured: &[ProviderId],
) -> Negative<'c, T> {
    match set_aside {
        Some(earlier) => firmer_negative(earlier, later, configured),
        None => later,
    }
}

/// How many skipped providers a walk still owes a trial: every one
/// of them on an interactive walk, which the gate would have
/// admitted through the open breaker anyway, and none on a
/// background walk, which keeps the skip.
fn trials_owed(priority: ScrapePriority, skipped: usize) -> usize {
    if matches!(priority, ScrapePriority::Interactive) {
        skipped
    } else {
        0
    }
}

/// The budget for the next attempt. The last provider with nobody
/// still owed an attempt gets the whole remainder; every other
/// attempt gets the attempt budget, out of what is left once one
/// attempt budget per provider still owed (`owed`) is held back —
/// a stalled attempt must not eat the trial a skipped provider is
/// due. None once the total, or what is left after the reserve, is
/// spent.
fn walk_budget(
    overall: tokio::time::Instant,
    total_budget: Duration,
    attempt_budget: Duration,
    last: bool,
    owed: usize,
) -> Option<Duration> {
    let remaining = total_budget.saturating_sub(overall.elapsed());
    if remaining.is_zero() {
        return None;
    }
    if last && owed == 0 {
        return Some(remaining);
    }
    let reserve = attempt_budget.saturating_mul(u32::try_from(owed).unwrap_or(u32::MAX));
    let free = remaining.saturating_sub(reserve);
    if free.is_zero() {
        return None;
    }
    Some(attempt_budget.min(free))
}

/// One bounded attempt against `provider`, its outcome recorded on
/// the provider's gate.
async fn try_provider<'c, 'g, A, C, G>(
    provider: ProviderId,
    budget: Duration,
    priority: ScrapePriority,
    client_for: &mut C,
    gate_of: &G,
    attempt: &mut A,
    walk: &mut Walk<'_>,
) -> Tried<'c, A::Output>
where
    A: Attempt,
    C: FnMut(ProviderId) -> crate::error::Result<Box<dyn Provider + 'c>>,
    G: Fn(ProviderId) -> &'g ScraperGate,
{
    let client = match client_for(provider) {
        Ok(c) => c,
        Err(error) => {
            walk.any_unreachable = true;
            walk.remembered_undenied |= walk.remembered == Some(provider);
            walk.first_unreachable.get_or_insert(NativeError {
                error,
                clean_miss: false,
                failed_at: None,
                refused_by_name: false,
            });
            return Tried::FailedOver;
        }
    };
    let started = tokio::time::Instant::now();
    // The client's own walk of a provider's servers shares what the
    // attempt has left among them, so it is told where the attempt
    // ends before the attempt runs — and told none once it is over:
    // the client an answer comes with outlives the attempt (a range
    // download resolves its later episodes against it), and a
    // deadline that outlived the attempt would cap every bounded
    // server at nothing once the window had passed.
    client.bound_attempt(Some(started + budget));
    let result = match tokio::time::timeout(budget, attempt.run(&*client)).await {
        Ok(result) => result,
        Err(_elapsed) => Err(NativeError {
            error: AniError::Timeout,
            clean_miss: false,
            failed_at: None,
            refused_by_name: false,
        }),
    };
    client.bound_attempt(None);
    if let Some(outcome) = breaker_outcome(priority, &result) {
        let observed_at = result
            .as_ref()
            .err()
            .and_then(|ne| ne.failed_at)
            .or_else(|| client.last_attempt_at())
            .unwrap_or(started);
        gate_of(provider).record(outcome, observed_at);
    }
    match result {
        Ok(value) if A::is_inconclusive(&value) => {
            // Found the show and said nothing about the mode: not
            // an answer to walk home with, and not a denial — the
            // walk moves on, holding the unknown verdict this
            // leaves.
            walk.any_unreachable = true;
            walk.remembered_undenied |= walk.remembered == Some(provider);
            Tried::Inconclusive(provider)
        }
        Ok(value) => {
            // Heard from: a remembered provider that answers for
            // itself has spoken for the row, whatever the answer
            // holds.
            if walk.remembered == Some(provider) {
                walk.remembered_undenied = false;
            }
            Tried::Answered(Attempted {
                provider,
                value,
                client,
                past_undenied_affinity: walk.remembered_undenied,
            })
        }
        Err(ne) if fails_over(&ne.error) => {
            walk.any_unreachable = true;
            walk.remembered_undenied |= walk.remembered == Some(provider);
            walk.first_unreachable.get_or_insert(ne);
            Tried::FailedOver
        }
        Err(ne) => {
            // Heard from: a remembered provider's clean miss denies
            // the show; its episode dead end found the show and
            // denies nothing.
            if walk.remembered == Some(provider) {
                walk.remembered_undenied = !ne.clean_miss;
            }
            Tried::Missed(ne, provider)
        }
    }
}

/// The walk's negative verdict so far — a negative answer, a miss,
/// the unknown verdict an inconclusive answer left, or the first
/// unreachable error when nothing answered — stands, unless
/// providers were skipped for refusing on an interactive walk, which
/// the gate would have admitted anyway — an open breaker's half-open
/// trial, a pause it ignores for a click. Those are asked now: an
/// answer that is not negative is the walk's, a negative answer, a
/// miss or an inconclusive answer of theirs replaces the verdict they
/// were asked for, author and all, by rank ([`firmer_negative`]): a
/// clean miss does not replace a negative that found the show, no
/// negative replaces the unknown verdict, equals keep the provider
/// earliest in the configured order, and one unreachable too leaves
/// it standing. A miss that
/// surfaces tells the attempt whose it is first; a clean miss reached
/// past a remembered provider that was not heard from does not
/// surface at all — that provider's unavailability does, nobody's
/// miss; a negative answer surfaces as its provider gave it, saying
/// whether it came past an undenied affinity as the walk finally
/// stands — a trial after it may have been the remembered provider's
/// own denial; the unknown verdict surfaces as a miss that is not
/// clean, attributed to nobody.
///
/// # Errors
/// The miss that stands.
#[allow(clippy::too_many_arguments)]
async fn retry_skipped<'c, 'g, A, C, G>(
    verdict: Negative<'c, A::Output>,
    overall: tokio::time::Instant,
    total_budget: Duration,
    attempt_budget: Duration,
    priority: ScrapePriority,
    client_for: &mut C,
    gate_of: &G,
    attempt: &mut A,
    walk: &mut Walk<'_>,
) -> Result<Attempted<'c, A::Output>, NativeError>
where
    A: Attempt,
    C: FnMut(ProviderId) -> crate::error::Result<Box<dyn Provider + 'c>>,
    G: Fn(ProviderId) -> &'g ScraperGate,
{
    let mut verdict = verdict;
    if trials_owed(priority, walk.skipped.len()) > 0 {
        let skipped = std::mem::take(&mut walk.skipped);
        let count = skipped.len();
        for (i, provider) in skipped.into_iter().enumerate() {
            // Each retry after this one is still owed its attempt.
            let owed = count - i - 1;
            let Some(budget) = walk_budget(overall, total_budget, attempt_budget, owed == 0, owed)
            else {
                break;
            };
            match try_provider(
                provider, budget, priority, client_for, gate_of, attempt, walk,
            )
            .await
            {
                Tried::Answered(answer) if !A::is_negative(&answer.value) => return Ok(answer),
                Tried::Answered(answer) => {
                    verdict = firmer_negative(verdict, Negative::Answer(answer), walk.configured);
                }
                Tried::FailedOver => {}
                Tried::Inconclusive(by) => {
                    verdict =
                        firmer_negative(verdict, Negative::Unknown(Some(by)), walk.configured);
                }
                Tried::Missed(ne, by) => {
                    verdict =
                        firmer_negative(verdict, Negative::Miss(ne, Some(by)), walk.configured);
                }
            }
        }
    }
    match verdict {
        Negative::Answer(mut answer) => {
            // The answer says what the walk finally knows, not what
            // it knew when the answer was given: a remembered
            // provider's trial after it may have denied the show —
            // a clean miss — and then the absence is its provider's
            // own, or found it and denied nothing, and then the
            // absence still came past an undenied affinity.
            answer.past_undenied_affinity = walk.remembered_undenied;
            Ok(answer)
        }
        Negative::Miss(mut error, by) => {
            if miss_past_affinity(walk.remembered_undenied, &error) {
                return Err(unavailability(walk.first_unreachable.take()));
            }
            // Past a remembered provider that has not denied the show,
            // the catalogue's refusal by name is no verdict on it: that
            // provider proved the show.
            error.refused_by_name &= !walk.remembered_undenied;
            if let Some(by) = by {
                attempt.missed_by(by);
            }
            Err(error)
        }
        // Nothing about the mode was said where the show was found:
        // not absence, and nobody's to persist.
        Negative::Unknown(by) => {
            tracing::debug!(provider = ?by, "walk: the show was found and nothing said about the mode");
            Err(NativeError {
                error: AniError::NoResults,
                clean_miss: false,
                failed_at: None,
                refused_by_name: false,
            })
        }
    }
}

/// The gate `provider`'s traffic is admitted through.
#[must_use]
pub fn gate_of(state: &AppState, provider: ProviderId) -> &ScraperGate {
    state.providers.gate(provider)
}

/// The production client for `provider`: the curl-impersonate
/// transport resolved through the bundled directory then PATH,
/// pointed at the site (or the origin the state's provider set points
/// it at, in tests), with every request admitted through the
/// provider's own gate at `priority` — the walk fans out into
/// candidate probes and the episode chain, and each of those is a
/// provider request the pacing contract covers, not just the search.
///
/// The direct route's client is built for one show, `direct`: the
/// show a route placed on it. hianime's checks its pick by `mal`, the
/// show's MyAnimeList id, when the route gives one.
///
/// # Errors
/// [`AniError::Network`] when no curl binary resolves at all — the
/// host cannot reach any provider by any transport — and for the
/// direct route asked with no show to answer for.
pub fn client_for<'a>(
    state: &'a AppState,
    provider: ProviderId,
    priority: ScrapePriority,
    direct: Option<&crate::scraper::direct::DirectShow>,
    mal: Option<u32>,
) -> crate::error::Result<Box<dyn Provider + 'a>> {
    #[cfg(test)]
    if let Some(table) = state.providers.stub(provider) {
        return Ok(Box::new(crate::scraper::table_provider::Gated::new(
            table,
            Some(gate_of(state, provider)),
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
    let fetch =
        crate::scraper::gated::GatedFetch::new(fetch, Some(gate_of(state, provider)), priority);
    let origin = state.providers.origin(provider);
    Ok(match provider {
        ProviderId::Hianime => {
            let client = match origin {
                Some(base) => crate::scraper::hianime::HianimeClient::with_base(fetch, base),
                None => crate::scraper::hianime::HianimeClient::new(fetch),
            };
            // A show with a MyAnimeList id has its pick checked by it.
            Box::new(match mal {
                Some(mal) => client.checking_mal(crate::scraper::hianime::mal_check::MalCheck {
                    mal,
                    pool: state.cache_pool.clone(),
                }),
                None => client,
            })
        }
        // The direct route answers for the one show a route placed on
        // it; asked without one, it has nothing to answer for and is
        // unreachable.
        ProviderId::Megaplay => {
            let Some(show) = direct else {
                return Err(AniError::Network);
            };
            match origin {
                Some(base) => Box::new(crate::scraper::direct::DirectClient::with_bases(
                    fetch,
                    show.clone(),
                    &format!("{base}/megaplay"),
                    &format!("{base}/zokoanime"),
                )),
                None => Box::new(crate::scraper::direct::DirectClient::new(
                    fetch,
                    show.clone(),
                )),
            }
        }
        // A test-only provider is nobody's site: it answers from the
        // table a test registered, or not at all.
        #[cfg(test)]
        ProviderId::TestA | ProviderId::TestB => return Err(AniError::Network),
    })
}

/// Run `attempt` against the state's providers in order, without the
/// direct route, under the resolve deadline, each on its own gate —
/// the walks' tests' entry. See [`with_failover`].
///
/// # Errors
/// As [`with_failover`].
#[cfg(test)]
pub async fn run<A: Attempt>(
    state: &AppState,
    priority: ScrapePriority,
    attempt: &mut A,
) -> Result<(), NativeError> {
    let route = crate::direct_route::Route::without_direct(state);
    run_from(state, &route, None, priority, attempt)
        .await
        .map(|_| ())
}

/// Run `attempt` along `route` — the order the show walks, and the show the
/// direct route answers for when it is in it ([`crate::direct_route`])
/// — starting from `remembered` — the provider a positive
/// availability row named — when the route lists it. With the direct
/// route's flag on, where the walk ended is counted
/// ([`crate::direct_route::counts`]). A show the
/// fallback proved playable during a primary outage stays playable
/// after the primary recovers: its clean miss would otherwise end
/// the walk on a show the row says is there.
///
/// # Errors
/// As [`with_failover`].
pub async fn run_from<'a, A: Attempt>(
    state: &'a AppState,
    route: &'a crate::direct_route::Route,
    remembered: Option<ProviderId>,
    priority: ScrapePriority,
    attempt: &mut A,
) -> Result<Attempted<'a, A::Output>, NativeError> {
    // Whether the direct route was asked — its client built for an
    // attempt — rather than only listed: a walk that started from a
    // remembered provider, or skipped the route for refusing, asked it
    // nothing.
    let asked_direct = std::sync::atomic::AtomicBool::new(false);
    let answered = with_failover(
        &route.order,
        remembered,
        priority,
        RESOLVE_DEADLINE,
        PRIMARY_ATTEMPT_BUDGET,
        |provider| {
            if provider == ProviderId::Megaplay {
                asked_direct.store(true, std::sync::atomic::Ordering::Relaxed);
            }
            client_for(state, provider, priority, route.direct.as_ref(), route.mal)
        },
        |provider| gate_of(state, provider),
        attempt,
    )
    .await;
    if route.on {
        let listed = route.order.contains(&ProviderId::Megaplay);
        let by = answered.as_ref().ok().map(|a| a.provider);
        if let Some(how) = crate::direct_route::counts::ended(
            listed,
            asked_direct.load(std::sync::atomic::Ordering::Relaxed),
            by,
        ) {
            crate::direct_route::counts::record(state, how);
        }
    }
    answered
}

/// `order` with `remembered` moved to the front when it is listed;
/// the rest keep their places. A provider the state does not list is
/// not asked on a row's say-so.
#[must_use]
pub fn order_with_affinity(
    order: &[ProviderId],
    remembered: Option<ProviderId>,
) -> Vec<ProviderId> {
    match remembered {
        Some(first) if order.contains(&first) => std::iter::once(first)
            .chain(order.iter().copied().filter(|p| *p != first))
            .collect(),
        _ => order.to_vec(),
    }
}

/// The play resolve as an attempt: alias walk, bounded probing,
/// episode-to-master resolution, reporting progress as it goes.
pub struct ResolveAttempt<'r, F> {
    /// What to resolve.
    pub request: NativeResolveRequest<'r>,
    /// Where the walk's progress lines go.
    pub on_progress: &'r mut F,
    /// The provider whose miss the walk returned, for the negative
    /// row to name — set by the walk, which knows whose verdict
    /// survived, not by the attempt, which only knows who was asked
    /// last.
    pub answered_by: Option<ProviderId>,
}

#[async_trait::async_trait]
impl<F: FnMut(ProgressLine) + Send> Attempt for ResolveAttempt<'_, F> {
    type Output = NativeResolved;

    async fn run(&mut self, provider: &dyn Provider) -> Result<NativeResolved, NativeError> {
        resolve_native(provider, self.request, self.on_progress).await
    }

    fn missed_by(&mut self, provider: ProviderId) {
        self.answered_by = Some(provider);
    }
}

#[cfg(test)]
#[path = "providers_test.rs"]
mod tests;
