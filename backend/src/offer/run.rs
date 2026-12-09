//! The executor of a play's plan ([`super::plan`]): asks each source in
//! turn, notes what it learns, checks the file it is served, and says
//! what the play gets.
//!
//! Each source is asked within its budget ([`super::plan::budget`]),
//! with a second of grace before the executor cuts it. A source that
//! says it does not have the episode is noted as not having it, and the
//! plan moves on. A source that did not answer is recorded in its own
//! health by the source itself; one the executor had to cut is recorded
//! here, as a site that did not answer. A refusal by the app's own gate
//! is never recorded.
//!
//! The file served first is checked against Kitsu's length for the
//! episode ([`super::length_check`]), and then against the subtitles
//! the viewer wants. See [`run`].
//!
//! After [`WATCHDOG`] with nothing served, counted from the play's
//! start ([`Since`]), the page is told the play is still working, and
//! told again at each source asked after that. A wait before the plan
//! runs counts too ([`before`]). The play is never cancelled for it.

use std::sync::Arc;
use std::time::Duration;

use super::plan::{plan, Copies, Step, View, Which};
use crate::cache::SqlitePool;
use crate::sources::health::{self, Failure, Outcome};
use crate::sources::notes::{self, Spot};
use crate::sources::{Cx, EpisodeAsk, Served, ShowQuery, Source, SourceError, SourceId};

/// How long a play runs with nothing served before the page is told it
/// is still working.
pub const WATCHDOG: Duration = Duration::from_secs(5);

/// How long past its budget a source is left before the executor cuts
/// it.
pub const GRACE: Duration = Duration::from_secs(1);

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
    /// Whether a named copy falls back to the numbered one.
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

/// [`run_since`], walked.
async fn walked(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Played, Unserved> {
    let now = crate::sources::facts::now();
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
                .map(|spot| notes::read(pool, &spot))
                .unwrap_or_default(),
        })
        .collect();
    let plan = plan(asked.ask, asked.show, &views, now, asked.copies);
    let steps: Vec<Step> = plan.asked().copied().collect();
    let mut walk = Walk {
        pool,
        seats,
        asked,
        answers: vec![None; steps.len()],
        steps,
        not_now: plan.skipped_unusable(),
        now,
        watch: Watch {
            due: since.due,
            told: since.told.is_some(),
            last: since.told.flatten(),
            on_still,
        },
    };
    for i in 0..walk.steps.len() {
        if let Some(served) = walk.served(i).await {
            let (i, served) = walk.length_checked(i, served).await;
            let (i, served) = walk.captions_checked(i, served).await;
            return Ok(Played {
                source: walk.steps[i].source,
                which: walk.steps[i].which,
                served,
            });
        }
    }
    Err(if walk.not_now {
        Unserved::NotNow
    } else {
        Unserved::Unavailable
    })
}

/// When a play began, as its watchdog counts: the moment it is due,
/// and whether the page has been told.
#[derive(Debug)]
pub struct Since {
    due: tokio::time::Instant,
    /// The source the page was told of before the plan ran, until the
    /// plan asks it: the page is not told of it twice in a row.
    told: Option<Option<SourceId>>,
}

impl Since {
    /// A play beginning now.
    #[must_use]
    pub fn now() -> Self {
        Self {
            due: tokio::time::Instant::now() + WATCHDOG,
            told: None,
        }
    }
}

/// `work`, done before any source is asked, with the page told of
/// `first` if the watchdog comes due meanwhile.
pub async fn before<F: std::future::Future>(
    work: F,
    since: &mut Since,
    first: Option<SourceId>,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> F::Output {
    if since.told.is_some() {
        return work.await;
    }
    tokio::pin!(work);
    tokio::select! {
        out = &mut work => return out,
        () = tokio::time::sleep_until(since.due) => {}
    }
    if let Some(id) = first {
        on_still(id);
    }
    since.told = Some(first);
    work.await
}

/// [`run`], for a play that began at `since`.
///
/// # Errors
/// As [`run`].
pub async fn run_since(
    pool: &SqlitePool,
    seats: &[Seat],
    asked: &Asked<'_>,
    since: Since,
    on_still: &mut (dyn FnMut(SourceId) + Send),
) -> Result<Played, Unserved> {
    walked(pool, seats, asked, since, on_still).await
}

/// One play's walk down its plan: the steps asked, what each answered,
/// and whether anything said "not now".
struct Walk<'a, 'f> {
    pool: &'a SqlitePool,
    seats: &'a [Seat],
    asked: &'a Asked<'a>,
    steps: Vec<Step>,
    /// What each step answered, once it was asked: the file, or
    /// nothing.
    answers: Vec<Option<Option<Served>>>,
    not_now: bool,
    now: u64,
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
        if self.steps[i].which == Which::AsAsked && ask.version.is_some() {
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
        let answer = self.ask(i).await;
        self.answers[i] = Some(answer.clone());
        answer
    }

    async fn ask(&mut self, i: usize) -> Option<Served> {
        let seat = self.seat(i).clone();
        let id = self.steps[i].source;
        let descriptor = seat.source.descriptor();
        let budget = super::plan::budget(
            descriptor.addressing,
            seat.source.heard_this_launch(),
            seat.trial_due,
        );
        let ask = EpisodeAsk {
            version: match self.steps[i].which {
                Which::AsAsked => self.asked.ask.version.clone(),
                Which::Default => None,
            },
            budget,
            ..self.asked.ask.clone()
        };
        self.watch.asking(id);
        let resolving = seat.source.resolve(&self.asked.cx, self.asked.show, &ask);
        let answer = self
            .watch
            .over(id, tokio::time::timeout(budget.total + GRACE, resolving))
            .await;
        let spot = self.spot(i);
        match answer {
            Ok(Ok(served)) => {
                if let Some(spot) = &spot {
                    let languages = served
                        .subtitle_languages()
                        .into_iter()
                        .map(str::to_owned)
                        .collect();
                    notes::note_subtitles(self.pool, spot, languages, self.now);
                }
                Some(served)
            }
            Ok(Err(error)) => {
                self.failed(spot.as_ref(), &error);
                None
            }
            Err(_) => {
                tracing::debug!(source = id.label(), "sources: cut past its budget");
                health::record(self.pool, id, Outcome::Failed(Failure::AtOnce), self.now);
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

/// The watchdog: tells the page, once a play has run [`WATCHDOG`] with
/// nothing served, which source it is asking, and again at each source
/// asked after.
struct Watch<'f> {
    due: tokio::time::Instant,
    told: bool,
    /// The source the page was last told of before the plan ran.
    last: Option<SourceId>,
    on_still: &'f mut (dyn FnMut(SourceId) + Send),
}

impl Watch<'_> {
    /// A source is about to be asked.
    fn asking(&mut self, id: SourceId) {
        if self.told && self.last.take() != Some(id) {
            (self.on_still)(id);
        }
    }

    /// `work`, done for `id`, with the page told if the watchdog comes
    /// due meanwhile.
    async fn over<F: std::future::Future>(&mut self, id: SourceId, work: F) -> F::Output {
        tokio::pin!(work);
        loop {
            tokio::select! {
                out = &mut work => return out,
                () = tokio::time::sleep_until(self.due), if !self.told => {
                    self.told = true;
                    (self.on_still)(id);
                }
            }
        }
    }
}

#[path = "run_length.rs"]
mod length;

#[path = "run_captions.rs"]
mod captions;

#[cfg(test)]
#[path = "run_fake_test.rs"]
pub(crate) mod fake;

#[cfg(test)]
#[path = "run_test.rs"]
mod tests;

#[cfg(test)]
#[path = "run_length_test.rs"]
mod length_tests;

#[cfg(test)]
#[path = "run_captions_test.rs"]
mod captions_tests;
