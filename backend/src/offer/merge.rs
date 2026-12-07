//! What of a show can be played, and how far, from every source's
//! own facts.
//!
//! Each video source says what it holds of a show in one audio, and
//! [`merge`] unites those sayings into one answer, the [`ShowOffer`]
//! the pages read. Nothing in it is one source's saved answer: an
//! episode is offered when any source that can be asked now holds
//! it, and the count offered is as far as those sources reach
//! together.
//!
//! A source arrives here as a [`SourceView`]: whether it can be
//! asked now, and what it says. It arrives without a name. The merge
//! cannot tell a source that is down from any other that cannot be
//! asked, and a source that is switched off is not among the views
//! at all. So no field of the answer, and no reason in it, names a
//! source.
//!
//! [`merge`] is a pure reading of what it is handed. It reads no
//! clock: how long a source's fact stays good is that source's own
//! rule, settled before its view is built.

use std::cmp::Ordering;
use std::collections::BTreeSet;

use serde::Serialize;

use super::resume::{self, Around, Other, OtherAudio, Span};
use crate::sources::{Ceiling, SourceError, Survey, Version};

/// Whether a source can be asked now.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Standing {
    /// It can: what it holds can be played.
    Usable,
    /// It cannot. What it holds exists, and cannot be played now.
    Unusable,
}

/// What a source holds of a show in one audio.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Holdings {
    /// The highest whole episode it holds. `None` when how far it
    /// goes was not read.
    pub reach: Option<u32>,
    /// Whole episodes up to its reach that it is known not to hold.
    pub absent: Vec<u32>,
    /// The labels of what it lists beside whole episodes.
    pub extras: Vec<String>,
    /// The copies of the show it lists.
    pub versions: Vec<Version>,
}

impl From<Survey> for Holdings {
    fn from(survey: Survey) -> Self {
        Self {
            reach: survey.reach,
            absent: Vec::new(),
            extras: survey.extras,
            versions: survey.versions,
        }
    }
}

impl Holdings {
    /// Whether there is anything here to play, or anything unread
    /// that may be.
    fn holds_anything(&self) -> bool {
        self.reach != Some(0) || !self.extras.is_empty()
    }

    /// Whether whole episode `episode` is held.
    fn holds(&self, episode: u32) -> bool {
        episode >= 1
            && self.reach.is_some_and(|reach| episode <= reach)
            && !self.absent.contains(&episode)
    }

    /// Whether the extra numbered `extra` is listed.
    fn lists(&self, extra: f64) -> bool {
        resume::extra_numbers(&self.extras).contains(&extra)
    }
}

/// What a source says of a show in one audio.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Facts {
    /// Nothing: it was not asked, did not answer, or its answer
    /// settled nothing.
    Unknown,
    /// It does not have the show.
    NotCarried,
    /// Its list names nothing for the show: read as not having it,
    /// and an inference where [`Self::NotCarried`] is an answer.
    NothingNamed,
    /// It has the show, and holds this of it.
    Carried(Holdings),
}

impl Facts {
    /// What a source's answer to "how far do you go" comes to.
    #[must_use]
    pub fn of(answer: &Result<Survey, SourceError>) -> Self {
        match answer {
            Ok(survey) => Self::Carried(survey.clone().into()),
            Err(SourceError::NotCarried) => Self::NotCarried,
            Err(SourceError::NothingNamed) => Self::NothingNamed,
            Err(
                SourceError::Unreachable(_)
                | SourceError::Inconclusive
                | SourceError::NoSuchEpisode,
            ) => Self::Unknown,
        }
    }

    /// What is held, when the source has anything of the show.
    fn held(&self) -> Option<&Holdings> {
        match self {
            Self::Carried(held) if held.holds_anything() => Some(held),
            _ => None,
        }
    }

    /// Whether the source says the show is not on it, in this audio.
    fn denies(&self) -> bool {
        match self {
            Self::NotCarried | Self::NothingNamed => true,
            Self::Carried(held) => !held.holds_anything(),
            Self::Unknown => false,
        }
    }
}

/// One source, as the merge sees it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SourceView {
    /// Whether it can be asked now.
    pub standing: Standing,
    /// What it says of the show.
    pub facts: Facts,
    /// Whether a reading of it is still out, to land after this
    /// answer.
    pub pending: bool,
}

impl SourceView {
    /// What is held, when the source has standing `standing` and has
    /// anything of the show.
    fn held(&self, standing: Standing) -> Option<&Holdings> {
        self.facts.held().filter(|_| self.standing == standing)
    }

    /// Whether the source may hold more than it says and cannot be
    /// asked: it did not answer, or it cannot be asked and never read
    /// how far it goes.
    fn silent(&self) -> bool {
        self.facts == Facts::Unknown
            || self
                .held(Standing::Unusable)
                .is_some_and(|held| held.reach.is_none())
    }

    /// Whether the source may yet say it holds more: a reading of it
    /// is out, or it can be asked and has not read how far it goes.
    fn open(&self) -> bool {
        (self.pending && self.facts == Facts::Unknown)
            || self
                .held(Standing::Usable)
                .is_some_and(|held| held.reach.is_none())
    }
}

/// Why an episode that exists cannot be played now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Reason {
    /// Every source answered, and none holds it.
    NotHostedYet,
    /// What holds it, or may hold it, cannot be asked now.
    SourceUnreachable,
}

/// A run of whole episodes that exist and cannot be played now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Withheld {
    /// The first episode of the run.
    pub from: u32,
    /// The last episode of the run.
    pub to: u32,
    /// Why none of them can be played.
    pub reason: Reason,
}

/// Why an answer that offers nothing is not a verdict. The released
/// answer's words for the same two things.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Unsettled {
    /// Every source denied the show, and at least one inferred it
    /// from the names its list holds.
    Refused,
    /// Not known: something did not answer, cannot be asked, or
    /// there was nothing to ask.
    Unanswered,
}

/// One copy of a show, as the pages are told of it: the three
/// fields the released answer lists a version with.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct OfferedVersion {
    /// The label that tells the copy apart.
    pub kind: String,
    /// What a play names the copy by.
    pub show_key: String,
    /// Whether the copy has the audio asked for, when that was read.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub has_mode: Option<bool>,
}

impl From<&Version> for OfferedVersion {
    fn from(version: &Version) -> Self {
        Self {
            kind: version.label.clone(),
            show_key: version.key.clone(),
            has_mode: version.in_audio,
        }
    }
}

/// The episode Continue plays, and whether it can be played now.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Resume {
    /// The episode the viewer's history leads to. Never moved to
    /// another because this one cannot be played.
    pub episode: f64,
    /// Why it cannot be played now, when it is known not to be.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub withheld: Option<Reason>,
}

/// Where the viewer stands in the show, as the page that asks knows
/// it.
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Place {
    /// The last episode watched, when the viewer's history has one.
    pub last_watched: Option<f64>,
    /// Whether that episode was left part-way.
    pub left_part_way: bool,
    /// The episode being played, when one is.
    pub playing: Option<f64>,
}

/// What the answer is asked with, beside the sources' views.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Asked {
    /// Where the viewer stands.
    pub place: Place,
    /// How many episodes Kitsu gives the show, when it gives a count.
    pub kitsu_count: Option<u32>,
    /// How far the catalogue says the show goes.
    pub ceiling: Ceiling,
    /// What is kept of the show in the other audio.
    pub other_audio: Option<Other>,
}

/// What of a show can be played, and how far: the answer of the
/// check in the video sources' mode.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ShowOffer {
    /// Whether anything of the show can be played now.
    pub available: bool,
    /// The last episode of the unbroken run from episode 1 that can
    /// be played now: zero when episode 1 cannot. `None` when
    /// nothing can be played, or no source read how far it goes.
    pub episode_count: Option<u32>,
    /// The labels of the extras that can be played now, in the order
    /// of their numbers.
    pub extra_episodes: Vec<String>,
    /// Present when the answer offers nothing and is no verdict.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unsettled: Option<Unsettled>,
    /// The show's copies, when a source lists it in several.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub versions: Vec<OfferedVersion>,
    /// The highest whole episode known to exist: held by any source,
    /// asked or not, or counted by the catalogue. `None` when
    /// neither says.
    pub known_upto: Option<u32>,
    /// Whole episodes that can be played now past the run from 1.
    pub also_playable: Vec<Span>,
    /// Whole episodes that exist and cannot be played now.
    pub withheld: Vec<Withheld>,
    /// The episode Continue plays.
    pub resume: Resume,
    /// The steps around the episode being played, when one is.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub around: Option<Around>,
    /// The range a download opens on.
    pub download: Span,
    /// What is known of the other audio.
    pub other_audio: OtherAudio,
    /// Whether a source's reading is still out. The answer is then
    /// read once more when it lands.
    pub pending: bool,
    /// A mark that changes when anything else here but `pending`
    /// does.
    pub revision: String,
}

impl ShowOffer {
    /// What this answer is to the other audio's: whether the show
    /// can be played in this one, and how far. `None` unless it is a
    /// verdict, which a refusal by name is not: that one is asked
    /// again on the next look and never kept.
    #[must_use]
    pub fn as_other(&self) -> Option<Other> {
        match (self.available, self.unsettled) {
            (true, _) => Some(Other {
                available: true,
                count: self.episode_count,
            }),
            (false, None) => Some(Other {
                available: false,
                count: None,
            }),
            (false, Some(_)) => None,
        }
    }
}

/// What one episode comes to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Class {
    /// A source that can be asked holds it.
    Playable,
    /// It cannot be played now, for this reason.
    Held(Reason),
    /// Not known: a source may yet say it holds it.
    Open,
}

impl Class {
    const fn withheld(self) -> Option<Reason> {
        match self {
            Self::Held(reason) => Some(reason),
            Self::Playable | Self::Open => None,
        }
    }
}

/// The sources' views, read together.
struct United<'v> {
    views: &'v [SourceView],
}

impl<'v> United<'v> {
    fn held(&self, standing: Standing) -> impl Iterator<Item = &'v Holdings> + '_ {
        self.views
            .iter()
            .filter_map(move |view| view.held(standing))
    }

    /// What an episode comes to, given whether a source `has` it.
    /// The first of these that is true: a source that can be asked
    /// has it; one that cannot be asked has it; a source may yet say
    /// it has it; a source that may have it cannot be asked; every
    /// source answered and none has it.
    fn class(&self, has: impl Fn(&Holdings) -> bool) -> Class {
        if self.held(Standing::Usable).any(&has) {
            Class::Playable
        } else if self.held(Standing::Unusable).any(&has) {
            Class::Held(Reason::SourceUnreachable)
        } else if self.views.is_empty() || self.views.iter().any(SourceView::open) {
            Class::Open
        } else if self.views.iter().any(SourceView::silent) {
            Class::Held(Reason::SourceUnreachable)
        } else {
            Class::Held(Reason::NotHostedYet)
        }
    }

    /// What `episode` comes to: a whole episode by who holds it, an
    /// extra by who lists it.
    fn class_of(&self, episode: f64) -> Class {
        if episode.fract() != 0.0 {
            return self.class(|held| held.lists(episode));
        }
        // A number no whole episode can have is held by nobody.
        let number = (episode >= 1.0 && episode <= f64::from(u32::MAX))
            .then(|| format!("{episode:.0}").parse::<u32>().ok())
            .flatten();
        self.class(|held| number.is_some_and(|n| held.holds(n)))
    }

    /// The highest whole episode any source holds.
    fn top(&self) -> Option<u32> {
        self.views
            .iter()
            .filter_map(|view| view.facts.held()?.reach)
            .max()
    }

    /// The whole episodes from 1 to `upto`, cut into runs of one
    /// class. What an episode comes to changes only after a source's
    /// reach and around an episode a source lacks, so those are the
    /// only places a run can end, however long the show.
    fn runs(&self, upto: u32) -> Vec<(Span, Class)> {
        let mut ends: BTreeSet<u32> = BTreeSet::from([upto]);
        for held in self.views.iter().filter_map(|view| view.facts.held()) {
            ends.extend(held.reach);
            for absent in &held.absent {
                ends.insert(*absent);
                ends.extend(absent.checked_sub(1));
            }
        }
        let mut runs: Vec<(Span, Class)> = Vec::new();
        let mut from = 1;
        for to in ends.into_iter().filter(|end| (1..=upto).contains(end)) {
            let class = self.class(|held| held.holds(to));
            match runs.last_mut() {
                Some((span, last)) if *last == class => span.to = to,
                _ => runs.push((Span { from, to }, class)),
            }
            from = to + 1;
        }
        runs
    }

    /// The extras a source that can be asked lists, in the order of
    /// their numbers, each once. A label that names no number keeps
    /// its place after those that do.
    fn extras(&self) -> Vec<String> {
        let mut labels: Vec<&String> = Vec::new();
        for label in self.held(Standing::Usable).flat_map(|held| &held.extras) {
            if !labels.contains(&label) {
                labels.push(label);
            }
        }
        let number = |label: &String| label.trim().parse::<f64>().ok().filter(|n| n.is_finite());
        labels.sort_by(|a, b| {
            match (number(a), number(b)) {
                (Some(x), Some(y)) => x.total_cmp(&y),
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (None, None) => Ordering::Equal,
            }
            // Two labels of one number are told apart by their text,
            // so the order the sources came in decides nothing.
            .then_with(|| a.cmp(b))
        });
        labels.into_iter().cloned().collect()
    }

    /// Why an answer that offers nothing is no verdict, or `None`
    /// when it is one: every source denied the show, each on an
    /// answer of its own.
    fn unsettled(&self) -> Option<Unsettled> {
        let denied = !self.views.is_empty() && self.views.iter().all(|view| view.facts.denies());
        if !denied {
            return Some(Unsettled::Unanswered);
        }
        self.views
            .iter()
            .any(|view| view.facts == Facts::NothingNamed)
            .then_some(Unsettled::Refused)
    }
}

/// The furthest whole episode a source that can be asked reaches.
/// `None` when none holds the show with a reach it read.
#[must_use]
pub fn reach_together(views: &[SourceView]) -> Option<u32> {
    views
        .iter()
        .filter_map(|view| view.held(Standing::Usable)?.reach)
        .max()
}

/// Whether a source that can be asked holds anything of the show.
#[must_use]
pub fn anything_playable(views: &[SourceView]) -> bool {
    views
        .iter()
        .any(|view| view.held(Standing::Usable).is_some())
}

/// How far the catalogue says the show goes, when it says.
const fn counted(ceiling: Ceiling) -> Option<u32> {
    match ceiling {
        Ceiling::Count(n) | Ceiling::Hint(n) => Some(n),
        Ceiling::Unknown => None,
    }
}

/// A mark of `offer` that is the same for the same answer on any
/// launch: 64-bit FNV-1a over the answer as it is written, less its
/// `pending` and the mark itself.
fn revision(offer: &ShowOffer) -> String {
    let unmarked = ShowOffer {
        pending: false,
        revision: String::new(),
        ..offer.clone()
    };
    let written = serde_json::to_vec(&unmarked).unwrap_or_default();
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for byte in written {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

/// What of a show can be played, and how far, from `views`: every
/// source that is switched on and can address the show, each with
/// what it says in the audio asked.
///
/// - An episode can be played when a source that can be asked holds
///   it. The count is the end of the unbroken run of such episodes
///   from 1, and playable episodes past a gap are listed apart.
/// - An episode that exists and cannot be played is withheld, with
///   the reason: a source that cannot be asked holds it or may, or
///   every source answered and none holds it. Nothing is withheld
///   past what a source reaches or the catalogue counts, so a show
///   on air with no hint of how far it has got withholds nothing
///   ahead. Nothing is withheld that a source may yet say it holds:
///   one whose reading is still out, or one that can be asked and
///   has not read how far it goes.
/// - Extras and copies are those of the sources that can be asked.
///   An extra nobody can play is left out.
/// - With nothing to play, the answer is a verdict only when every
///   source denied the show.
/// - Continue's episode is the one history leads to under the cap of
///   what is known to exist, marked when it cannot be played. A step
///   around the playing episode is offered among what can be played,
///   and never onto a withheld episode.
#[must_use]
pub fn merge(asked: &Asked, views: &[SourceView]) -> ShowOffer {
    let united = United { views };
    let available = united.held(Standing::Usable).next().is_some();
    let known_upto = united.top().max(counted(asked.ceiling));
    let runs = known_upto.map_or_else(Vec::new, |upto| united.runs(upto));
    let playable = || {
        runs.iter()
            .filter(|(_, class)| *class == Class::Playable)
            .map(|(span, _)| *span)
    };
    let run = playable()
        .next()
        .filter(|span| span.from == 1)
        .map_or(0, |span| span.to);
    // A count is stated only when a source that can be asked read
    // how far it goes.
    let counts = united
        .held(Standing::Usable)
        .any(|held| held.reach.is_some());
    let episode_count = counts.then_some(run);

    let extra_episodes = united.extras();
    let extras = resume::extra_numbers(&extra_episodes);
    let target = resume::resume(
        asked.place.last_watched,
        known_upto.or(asked.kitsu_count),
        asked.place.left_part_way,
    );
    // A step stays among what can be played. With no count read it
    // is bounded as it was: by Kitsu's count, or not at all.
    let step_cap = if counts {
        Some(playable().map(|span| span.to).max().unwrap_or(0))
    } else {
        asked.kitsu_count
    };
    let step = |to: Option<f64>| to.filter(|to| united.class_of(*to).withheld().is_none());
    let around = asked.place.playing.map(|playing| {
        let offered = resume::around(playing, step_cap, &extras);
        Around {
            previous: step(offered.previous),
            next: step(offered.next),
        }
    });

    let mut offer = ShowOffer {
        available,
        episode_count,
        unsettled: if available { None } else { united.unsettled() },
        versions: united
            .held(Standing::Usable)
            .flat_map(|held| held.versions.iter().map(OfferedVersion::from))
            .collect(),
        known_upto,
        also_playable: playable().filter(|span| span.from > run).collect(),
        withheld: runs
            .iter()
            .filter_map(|(span, class)| {
                class.withheld().map(|reason| Withheld {
                    from: span.from,
                    to: span.to,
                    reason,
                })
            })
            .collect(),
        resume: Resume {
            episode: target,
            withheld: united.class_of(target).withheld(),
        },
        around,
        download: resume::download(episode_count.or(asked.kitsu_count)),
        other_audio: resume::other_audio(asked.other_audio, asked.place.playing),
        extra_episodes,
        pending: views.iter().any(|view| view.pending),
        revision: String::new(),
    };
    offer.revision = revision(&offer);
    offer
}

#[cfg(test)]
#[path = "merge_test.rs"]
mod tests;

#[cfg(test)]
#[path = "merge_prop_test.rs"]
mod prop_tests;
