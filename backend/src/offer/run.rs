//! The executor of a play's plan ([`super::plan`]): asks each source in
//! turn, notes what it learns, checks the file it is served, and says
//! what the play gets. A source with a list of its own that cannot be
//! asked now is put the ask with its site closed, in its place in the
//! order ([`super::plan::Plan::walked`]), so what it remembers may
//! serve.
//!
//! Each source is asked within its budget ([`super::plan::budget`]),
//! with a second of grace before the executor cuts it. A source that
//! says it does not have the episode is noted as not having it, and the
//! plan moves on. A source that did not answer is recorded in its own
//! health by the source itself; one the executor had to cut is recorded
//! here, as a slow answer of its site
//! ([`crate::sources::health::Failure::Slow`]), unless nobody waits on
//! the request ([`crate::sources::health::cut_is_failure`]): a paced
//! one's budget may have been spent by the app's own pacing. A refusal
//! by the app's own gate is never recorded.
//!
//! A file served for a dub is judged before it is taken
//! ([`crate::sources::dub`]): one that holds no dub is passed over, as
//! a source that does not have the episode is, and the play that ends
//! with nothing served says so ([`Unserved::NoDub`]). The file taken is
//! checked against Kitsu's length for the episode
//! ([`super::length_check`]), and then against the subtitles the viewer
//! wants. See [`run`].
//!
//! After [`WATCHDOG`] with nothing served, counted from the play's
//! start ([`Since`]), the page is told the play is still working, and
//! told again at each source asked after that. A wait before the plan
//! runs counts too ([`before`]). Telling the page cancels nothing.
//!
//! The whole play has [`DEADLINE`], counted from the same start: the
//! catalogue's read ([`super::play`]), every source asked and every
//! check of a file served. Past it the walk is dropped where it
//! stands, a source still being asked with it, and the play is
//! [`Unserved::NotNow`]. Nothing is recorded of a source cut so: it did
//! not get its own budget. What the walk noted before stays, since each
//! note is written as it is learned. One exception: a play a viewer
//! waits on that holds a file past its checks stops searching for a
//! better one with the viewer's subtitle language [`CAPTIONS_MARGIN`]
//! before the minute, and plays the file in hand.

use std::sync::Arc;
use std::time::Duration;

use super::plan::{plan, Copies, Step, View, Which};
use crate::cache::SqlitePool;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::notes::{self, Spot};
use crate::sources::{
    Cx, EpisodeAsk, Served, ShowQuery, SiteAccess, Source, SourceError, SourceId,
};

/// How long a play runs with nothing served before the page is told it
/// is still working.
pub const WATCHDOG: Duration = Duration::from_secs(5);

/// How long past its budget a source is left before the executor cuts
/// it.
pub const GRACE: Duration = Duration::from_secs(1);

/// How long before the play's minute the search for a file with the
/// viewer's subtitle language ends, in a play a viewer waits on, when a
/// file the play may take is already in hand and checked: the file in
/// hand then plays without the language. What is left of the play past
/// it is the dub self-check's sample and the answer, synchronous work
/// that asks no site and finishes as the cut fires. The margin is not
/// that work's time but a guard against leaning on two timers firing
/// in order: two of the executor's [`GRACE`] seconds, the slack it
/// already gives a source past its own budget.
pub const CAPTIONS_MARGIN: Duration = Duration::from_secs(2);

/// How long a whole play has, counted from its start ([`Since`]): the
/// minute a play with the video sources switched off has
/// ([`crate::commands::play_native_resolve::RESOLVE_DEADLINE`]).
pub const DEADLINE: Duration = crate::commands::play_native_resolve::RESOLVE_DEADLINE;

/// One source as a play sees it.
#[derive(Clone)]
pub struct Seat {
    /// The source.
    pub source: Arc<dyn Source>,
    /// Whether it can be asked now.
    pub usable: bool,
    /// Whether it is down and due a trial.
    pub trial_due: bool,
}

/// What one play asks.
#[derive(Debug, Clone, Copy)]
pub struct Asked<'a> {
    /// The show.
    pub show: &'a ShowQuery,
    /// The episode, the audio and the copy, with the viewer's captions.
    pub ask: &'a EpisodeAsk,
    /// Who asks.
    pub cx: Cx,
    /// The copies the play takes: whether a named copy falls back to
    /// the numbered one, and whether the numbered copy may be served in
    /// another.
    pub copies: Copies,
}

/// What a play is served.
#[derive(Debug, Clone, PartialEq)]
pub struct Played {
    /// The source that served it.
    pub source: SourceId,
    /// The copy it is.
    pub which: Which,
    /// The stream and what was read of the file.
    pub served: Served,
    /// Whether the length check found the file near Kitsu's length of
    /// the episode: a file that holds its episode alone.
    pub alone: bool,
}

/// Why nothing was served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unserved {
    /// A source that might have had it did not answer, answered
    /// nothing that settles it, or could not be asked: the episode
    /// cannot be played right now.
    NotNow,
    /// Every source that could be asked said it does not have it.
    Unavailable,
    /// A dub was asked, and every file served as one held the original
    /// audio, while every other source that could be asked said it
    /// does not have the episode. `sub_served` says whether a source
    /// was seen serving the episode's sub.
    NoDub {
        /// Whether a source was seen serving the episode's sub.
        sub_served: bool,
    },
}

/// Run the plan for `asked` over `seats`, telling `on_still` which
/// source is being asked once the play has run [`WATCHDOG`] with
/// nothing served, and at each source asked after that.
///
/// # Errors
/// [`Unserved`] when no source served the episode.
pub async fn run(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Played, Unserved> {
    run_since(pool, seats, asked, Since::now(), on_still).await
}

/// The walk of [`run_since`], [`run_reading`] and [`run_sampling`]:
/// what it reads of the self-check's record, and whether it samples,
/// as `install` says.
async fn run_on(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
    install: sample::Install<'_>,
) -> Result<(Played, Option<crate::sources::dub::Sample>), Unserved> {
    let now = crate::sources::facts::now();
    // A show not known to have finished is asked again whatever was
    // noted of the episode: a site can list one just aired before its
    // stream works.
    let held = notes::holds_for(pool, asked.show);
    let views: Vec<View> = seats
        .iter()
        .map(|seat| View {
            id: seat.source.descriptor().id,
            addressing: seat.source.descriptor().addressing,
            usable: seat.usable,
            notes: asked
                .ask
                .number()
                .and_then(|n| seat.source.spot(asked.show, asked.ask.audio, n))
                .map(|spot| notes::read_held(pool, &spot, held))
                .unwrap_or_default(),
        })
        .collect();
    let plan = plan(asked.ask, asked.show, &views, now, asked.copies);
    let (steps, sites) = plan.walked_apart();
    let mut walk = Walk {
        pool,
        seats,
        asked,
        answers: vec![None; steps.len()],
        unnoted: vec![false; steps.len()],
        unchecked: vec![false; steps.len()],
        steps,
        sites,
        // No source seated is no source that said no.
        not_now: plan.skipped_unusable() || seats.is_empty(),
        no_dub: dub::passed_over(pool, seats, asked, &plan),
        judged: None,
        skipped: plan.skipped_for_a_note(),
        cut: since
            .deadline()
            .checked_sub(CAPTIONS_MARGIN)
            .unwrap_or_else(|| since.deadline()),
        now,
        install,
        watch: Watch {
            due: since.due,
            told: since.told.is_some(),
            last: since.told.flatten(),
            on_still,
        },
    };
    // Past the play's minute, whatever is still being asked is
    // dropped, its requests with it, and nothing is recorded of it: it
    // did not get its own budget. What the walk noted before stays.
    tokio::time::timeout_at(since.deadline(), walk.through())
        .await
        .unwrap_or_else(|_| {
            tracing::debug!("sources: the play's minute is up");
            Err(Unserved::NotNow)
        })
}

/// One play's walk down its plan: the steps asked, what each answered,
/// and whether anything said "not now".
struct Walk<'a, 'f> {
    pool: &'a SqlitePool,
    seats: &'a [Seat],
    asked: &'a Asked<'a>,
    steps: Vec<Step>,
    /// Whether each step's source may ask its site.
    sites: Vec<SiteAccess>,
    /// What each step answered, once it was asked: the file, or
    /// nothing.
    answers: Vec<Option<Option<Served>>>,
    /// The steps whose file came in a copy the plan has no step for,
    /// taken by a play naming none: no notes describe it.
    unnoted: Vec<bool>,
    not_now: bool,
    /// Whether a file served for the dub, or a source's note passed
    /// over, held no dub: `Some` with whether a source was seen serving
    /// the sub.
    no_dub: Option<bool>,
    /// What the length check found of the file it let play, when it
    /// judged one ([`length`]): the step, and whether the file was near
    /// Kitsu's length (`true`) or a real long file (`false`).
    judged: Option<(usize, bool)>,
    /// The sources the plan did not ask for a note of theirs: the
    /// episode is not there, or their file of it is the wrong one.
    skipped: Vec<SourceId>,
    /// When the search for a file with the viewer's subtitle language
    /// ends, a file in hand checked: [`CAPTIONS_MARGIN`] before the
    /// play's minute.
    cut: tokio::time::Instant,
    now: u64,
    /// Where the dub self-check keeps its record, and whether the play
    /// may be sampled.
    install: sample::Install<'a>,
    /// The steps whose file plays unchecked, a silent dub on its
    /// source's trust ([`crate::sources::dub::Judgment::unchecked`]).
    unchecked: Vec<bool>,
    watch: Watch<'f>,
}

impl Walk<'_, '_> {
    fn seat(&self, i: usize) -> &Seat {
        let id = self.steps[i].source;
        self.seats
            .iter()
            .find(|seat| seat.source.descriptor().id == id)
            .expect("a plan's step is a seated source")
    }

    /// The episode's number, when step `i` asks for the numbered copy
    /// of a numbered episode: what the source's notes describe.
    fn numbered(&self, i: usize) -> Option<u32> {
        let ask = self.asked.ask;
        if self.unnoted[i] || (self.steps[i].which == Which::AsAsked && ask.version.is_some()) {
            return None;
        }
        ask.number()
    }

    /// Where step `i`'s source keeps its notes of the file it is asked
    /// for, when it keeps any.
    fn spot(&self, i: usize) -> Option<Spot> {
        let number = self.numbered(i)?;
        self.seat(i)
            .source
            .spot(self.asked.show, self.asked.ask.audio, number)
    }

    /// What step `i` answers: asked once, with its budget, and noted.
    async fn served(&mut self, i: usize) -> Option<Served> {
        if let Some(answer) = &self.answers[i] {
            return answer.clone();
        }
        let answer = match self.ask(i).await {
            Some(served) => self.judged(i, served).await,
            None => None,
        };
        self.answers[i] = Some(answer.clone());
        answer
    }

    /// What step `i` asks its source: the play's ask, in the step's
    /// copy, within the source's budget.
    fn asking(&self, i: usize, seat: &Seat) -> EpisodeAsk {
        let budget = paced(
            self.asked.cx,
            super::plan::budget(
                seat.source.descriptor().addressing,
                seat.source.heard_this_launch(),
                seat.trial_due,
            ),
        );
        EpisodeAsk {
            version: match self.steps[i].which {
                Which::AsAsked => self.asked.ask.version.clone(),
                Which::Default => None,
            },
            budget,
            ..self.asked.ask.clone()
        }
    }

    async fn ask(&mut self, i: usize) -> Option<Served> {
        let seat = self.seat(i).clone();
        let id = self.steps[i].source;
        let ask = self.asking(i, &seat);
        let budget = ask.budget;
        self.watch.asking(id);
        let cx = Cx {
            site: self.sites[i],
            ..self.asked.cx
        };
        let resolving = seat.source.resolve(&cx, self.asked.show, &ask);
        let answer = self
            .watch
            .over(id, tokio::time::timeout(budget.total + GRACE, resolving))
            .await;
        match answer {
            Ok(Ok(served)) => self.answered(i, &ask, served),
            Ok(Err(error)) => {
                let spot = self.spot(i);
                self.failed(spot.as_ref(), &error);
                None
            }
            Err(_) => {
                tracing::debug!(source = id.label(), "sources: cut past its budget");
                if health::cut_is_failure(cx) {
                    health::record(self.pool, id, Outcome::Failed(Failure::Slow), self.now);
                }
                self.not_now = true;
                None
            }
        }
    }

    /// What a source's failure at `spot` comes to: "not there" noted,
    /// or the play made "not now".
    fn failed(&mut self, spot: Option<&Spot>, error: &SourceError) {
        match error {
            SourceError::NoSuchEpisode | SourceError::NotCarried | SourceError::NothingNamed => {
                if let Some(spot) = spot {
                    notes::note_not_there_spot(self.pool, spot, self.now);
                }
            }
            SourceError::Unreachable(_) | SourceError::Inconclusive => self.not_now = true,
        }
    }
}

/// `budget` for a request from `cx`: a paced one, which nobody waits
/// on and which the app's own pacing may hold, has no first-answer
/// window.
fn paced(cx: Cx, budget: crate::sources::Budget) -> crate::sources::Budget {
    if cx.class.paced() {
        crate::sources::Budget {
            first_answer: None,
            ..budget
        }
    } else {
        budget
    }
}

#[path = "run_watch.rs"]
mod watch;
use watch::Watch;
pub use watch::{before, Since};

#[path = "run_length.rs"]
mod length;

#[path = "run_joined.rs"]
mod joined;

#[path = "run_copies.rs"]
mod copies;

#[path = "run_captions.rs"]
mod captions;

#[path = "run_dub.rs"]
mod dub;

#[path = "run_sample.rs"]
mod sample;

#[path = "run_entry.rs"]
mod entry;
pub use entry::{run_reading, run_sampling, run_since};

#[cfg(test)]
#[path = "run_paced_test.rs"]
mod paced_tests;

#[cfg(test)]
#[path = "run_copies_test.rs"]
mod copies_tests;

#[cfg(test)]
#[path = "run_fake_test.rs"]
pub(crate) mod fake;

#[cfg(test)]
#[path = "run_test.rs"]
mod tests;

#[cfg(test)]
#[path = "run_deadline_test.rs"]
mod deadline_tests;

#[cfg(test)]
#[path = "run_closed_test.rs"]
mod closed_tests;

#[cfg(test)]
#[path = "run_length_test.rs"]
mod length_tests;

#[cfg(test)]
#[path = "run_length_table_test.rs"]
mod length_table_tests;

#[cfg(test)]
#[path = "run_captions_test.rs"]
mod captions_tests;

#[cfg(test)]
#[path = "run_dub_test.rs"]
mod dub_tests;

#[cfg(test)]
#[path = "run_joined_test.rs"]
mod joined_tests;

#[cfg(test)]
#[path = "run_sample_test.rs"]
mod sample_tests;
