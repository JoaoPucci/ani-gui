//! The questions every video source answers, and the words they are
//! asked and answered in.
//!
//! A caller holds a show as the catalogue knows it ([`ShowQuery`]) and
//! asks a [`Source`] one of three things: whether it carries the show
//! in an audio at all ([`Source::carries`]), how far it goes
//! ([`Source::survey`]), and what one episode resolves to
//! ([`Source::resolve`]). Each answer is that source's alone. A source
//! is never handed another source's answer, and what two sources say
//! about one episode meets only in its caller.
//!
//! [`ShowQuery`] carries what the catalogue reads for a show
//! ([`crate::sources::numbering`]). [`Survey`], [`EpisodeAsk`] and
//! [`Served`] are the contract's first shape: they carry what it
//! needs to be written against and tested. Every source implements
//! it: those asked by tracker number ([`crate::sources::by_number`])
//! and the one with a list of its own ([`crate::sources::listing`]).

use crate::error::AniError;
pub use crate::scraper::provider::{ResolvedStream, SubtitleTrack};

use super::numbering::{EpisodeFacts, Filing};
use super::Descriptor;

/// The audio a show is asked for in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Audio {
    /// The original audio, subtitled.
    Sub,
    /// The dubbed audio.
    Dub,
}

impl Audio {
    /// The audio as the site clients take it: `sub` or `dub`.
    #[must_use]
    pub const fn mode(self) -> &'static str {
        match self {
            Self::Sub => "sub",
            Self::Dub => "dub",
        }
    }

    /// The audio `mode` names: `sub` or `dub`, spelled exactly so, and
    /// nothing else.
    #[must_use]
    pub fn for_mode(mode: &str) -> Option<Self> {
        match mode {
            "sub" => Some(Self::Sub),
            "dub" => Some(Self::Dub),
            _ => None,
        }
    }
}

/// What a request is for. A source may pace or refuse by it: a card
/// check never queues ahead of a viewer waiting on a play.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum RequestClass {
    /// A viewer pressed play.
    ViewerPlay,
    /// The app is preparing a play nobody waits on yet: the episode
    /// the player plays next, or one a page warms ahead of a click.
    Preparing,
    /// A show's page is being drawn.
    ShowPage,
    /// A card on a list of shows is being checked for whether the
    /// show can be played.
    CardCheck,
    /// A viewer asked for a show to be checked again: they pressed an
    /// episode the app says cannot be played. What a source has kept
    /// is the claim being questioned, and is no answer to it.
    Recheck,
    /// The app checks a show again beside a viewer's play, to settle
    /// whether a guessed Continue card is that show
    /// ([`crate::sources::registry::hianime::guess_settle`]). The play
    /// never waits on it, and what a source has kept is no answer to
    /// it, as to a viewer's ask to check again.
    QuietRecheck,
}

impl RequestClass {
    /// Whether the app paces the request behind what a viewer waits
    /// on: a card's check, and a play the app prepares. Such a request
    /// running out of time on a clock that also ran while the app held
    /// it (a play's budget, the gate of a source with a list of its
    /// own) says nothing of the source, since the app's own pacing may
    /// have held it. A card's
    /// request to a source asked by number is cut by its site's pacer
    /// only once sent ([`crate::sources::by_number::pacer`]), and that
    /// cut is the site not answering.
    #[must_use]
    pub const fn paced(self) -> bool {
        matches!(self, Self::CardCheck | Self::Preparing)
    }

    /// Whether a viewer waits on the request: not on a card's check, a
    /// play the app prepares, or the quiet check beside a play. Only a
    /// request a viewer waits on may rest a site
    /// ([`crate::sources::health::failure_counts`]).
    #[must_use]
    pub const fn waited_on(self) -> bool {
        !matches!(self, Self::CardCheck | Self::Preparing | Self::QuietRecheck)
    }

    /// Whether what a source has kept may answer the request. A check
    /// again, a viewer's or the quiet one beside a play, is refused it.
    #[must_use]
    pub const fn kept_answers(self) -> bool {
        !matches!(self, Self::Recheck | Self::QuietRecheck)
    }
}

/// Whether a source may contact its site for this request.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum SiteAccess {
    /// The source is taken to be reachable and may be asked.
    Open,
    /// The source may not contact its site. It is switched on and
    /// taken to be down, and is still called for what only it can
    /// address; or the request is one that reads what is kept and
    /// asks nobody, as a batch of cards does. It answers from what
    /// it has stored. With nothing stored it answers
    /// [`SourceError::Inconclusive`] at once: no request was made,
    /// so nothing is said of the show and nothing of the source's
    /// health.
    Closed,
}

/// What every question to a source is asked with.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Cx {
    /// What the request is for.
    pub class: RequestClass,
    /// Whether the source may contact its site.
    pub site: SiteAccess,
}

/// A show as the catalogue knows it: what a source is given to find
/// the show by. It carries no age rating, and a source asked by
/// tracker number applies none.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ShowQuery {
    /// The show's Kitsu id.
    pub kitsu_id: String,
    /// The show's title.
    pub title: String,
    /// The other names the catalogue gives the show.
    pub aliases: Vec<String>,
    /// The show's MyAnimeList number, when one is known.
    pub mal_id: Option<u32>,
    /// How many episodes Kitsu gives the show, when it gives a count.
    pub episode_count: Option<u32>,
    /// The year the show began, when Kitsu dates it. A source with a
    /// list of its own tells two shows of one name apart by it. A
    /// source asked by tracker number does not read it.
    pub year: Option<u32>,
    /// Kitsu's kind of show, as Kitsu writes it: `TV`, `movie`,
    /// `special`, `OVA`, `ONA`. Read like [`Self::year`], and by the
    /// same sources.
    pub subtype: Option<String>,
    /// Kitsu's word on whether the show is airing, as Kitsu writes
    /// it: `finished`, `current`, `upcoming`, `unreleased`, `tba`. A
    /// source with a list of its own sets how long it keeps its
    /// answer by it: a "no" for a show that has not begun is good
    /// until it does. A source asked by tracker number does not read
    /// it.
    pub status: Option<String>,
    /// Where the show's episodes sit on its MyAnimeList entry
    /// ([`ShowQuery::numbered`] reads it).
    pub filing: Filing,
    /// What Kitsu says of the show's episodes, for those whose
    /// records are at hand, in the order of their numbers, each once
    /// ([`ShowQuery::facts`] reads it). An episode missing here is one
    /// nothing is known of, not one Kitsu does not list.
    pub episodes: Vec<EpisodeFacts>,
}

/// How far a survey is asked to look.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ceiling {
    /// The show is finished and Kitsu counts this many episodes.
    Count(u32),
    /// The show is on air and this many episodes are thought to have
    /// aired. A hint: the source may hold more, or fewer.
    Hint(u32),
    /// The show is on air and nothing says how far it has got.
    Unknown,
}

/// How far a source goes for a show in one audio, and what else it
/// lists.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Survey {
    /// The highest numbered episode the source holds in the audio
    /// asked. Zero when it holds none. `None` when the source holds
    /// the show and how far it goes was not read: the show is there,
    /// and no count is stated for it.
    pub reach: Option<u32>,
    /// The labels of what the source lists beside numbered episodes,
    /// in its order: a recap's `12.5`. Empty for a source asked by
    /// tracker number, which has no list to carry a label.
    pub extras: Vec<String>,
    /// The copies of the show the source lists, in its order. Empty
    /// when it lists the show once.
    pub versions: Vec<Version>,
}

impl Survey {
    /// Whether the survey found anything to play: an episode it
    /// reaches, an extra it lists, or a show whose reach was not
    /// read. A reach read as zero with no extra is a show the source
    /// has nothing of in the audio asked.
    #[must_use]
    pub fn holds_anything(&self) -> bool {
        self.reach != Some(0) || !self.extras.is_empty()
    }
}

/// One copy of a show, as the source that lists it tells it apart.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Version {
    /// The label the source lists the copy under, which
    /// [`EpisodeAsk::version`] names it by.
    pub label: String,
    /// The copy's own address on the source, in the source's
    /// writing. Nothing but that source reads into it.
    pub key: String,
    /// Whether the copy has the audio the survey was asked in.
    /// `None` when that was not read.
    pub in_audio: Option<bool>,
}

/// One episode, asked of one source.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EpisodeAsk {
    /// The episode as the app numbers it: `7`, or an extra's `12.5`.
    pub episode: String,
    /// The audio it is asked in.
    pub audio: Audio,
    /// The quality the stream is selected for, as the site clients
    /// take it.
    pub quality: String,
    /// The copy asked for, by the label its source lists it under.
    /// `None` asks for the copy the episode's number plays.
    pub version: Option<String>,
    /// The subtitles the viewer wants, which a source orders its
    /// tracks by.
    pub captions: Captions,
    /// How long the source has to answer.
    pub budget: Budget,
}

/// The subtitles a viewer wants of an episode: the choice last made
/// on the show in the play's audio, if one was, and the language the
/// app runs in.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Captions {
    /// The choice last made on the show in the play's audio, if one
    /// was: a language (a BCP 47 tag), or `off`, captions turned off,
    /// which wants no language.
    pub remembered: Option<String>,
    /// The language the app runs in (a BCP 47 tag). Empty names none.
    pub locale: String,
}

impl Captions {
    /// Whether `tracks` hold the language the viewer wants: the one
    /// last picked on the show when one was, else the app's. A viewer
    /// who wants no language, captions turned off among them, lacks
    /// nothing.
    #[must_use]
    pub fn found_in(&self, tracks: &[SubtitleTrack]) -> bool {
        self.remembered.as_deref() == Some("off")
            || crate::scraper::track_preference::has_wanted(tracks, self.wanted())
    }

    /// [`Self::found_in`] over a list of languages as a source's note
    /// keeps them (BCP 47 tags).
    #[must_use]
    pub fn found_among(&self, languages: &[String]) -> bool {
        let tracks: Vec<SubtitleTrack> = languages
            .iter()
            .map(|lang| SubtitleTrack {
                lang: lang.clone(),
                label: String::new(),
                default: false,
                url: String::new(),
            })
            .collect();
        self.found_in(&tracks)
    }

    /// The language [`Self::found_in`] looks for once captions are on:
    /// the one picked, else the app's. `off` never reaches it.
    fn wanted(&self) -> crate::scraper::track_preference::Wanted<'_> {
        crate::scraper::track_preference::Wanted {
            remembered: self.remembered.as_deref(),
            locale: &self.locale,
        }
    }
}

/// How long a source has to answer one question: a first answer from
/// its site within `first_answer`, when that is set, and the whole
/// answer within `total`, both from when the question is asked.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Budget {
    /// How long the site has to answer at all. `None` leaves it the
    /// whole of [`Self::total`].
    pub first_answer: Option<std::time::Duration>,
    /// How long the whole answer may take.
    pub total: std::time::Duration,
}

impl Default for Budget {
    /// A minute and no separate first answer: as long as the released
    /// resolve is given.
    fn default() -> Self {
        Self {
            first_answer: None,
            total: std::time::Duration::from_secs(60),
        }
    }
}

impl EpisodeAsk {
    /// The episode's number, when the ask is for a numbered episode:
    /// digits alone, naming an episode from 1 up. An extra's label
    /// names none.
    #[must_use]
    pub fn number(&self) -> Option<u32> {
        if !self.episode.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        self.episode.parse().ok().filter(|n| *n >= 1)
    }
}

/// What a source resolved an episode to: the stream, and what the
/// checks on a file read.
#[derive(Debug, Clone, PartialEq)]
pub struct Served {
    /// The stream the player loads, with the referer its fetches need
    /// and the subtitle tracks served beside it.
    pub stream: ResolvedStream,
    /// The file's length in seconds, when the source measured it.
    pub length_secs: Option<f64>,
    /// The languages of the file's separate audio tracks, in its
    /// order. Empty when the file carries its audio in one track.
    pub audio_languages: Vec<String>,
    /// The row of its own list the source served, from a source with
    /// a list of its own. `None` from a source asked by number, which
    /// serves the number asked.
    pub listed: Option<ListedRow>,
}

/// The row of its own list a source served: the episode a play
/// records, which a request by the number an earlier version gave it
/// names by another, and the names the released versions filed its
/// download under, which only the source they played from knows.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListedRow {
    /// The show's title on the source.
    pub title: String,
    /// The episode's number, in the entry's numbering.
    pub episode: String,
    /// The number an earlier version gave the episode, when it gave
    /// another: what a position kept from then is under.
    pub former: Option<String>,
    /// Whether the episode is a row past a count of the show no reading
    /// reached: an appended extra or a whole episode, unknown which.
    /// The renderer writes no tracker progress for it.
    pub unverified: bool,
    /// The copy that served, when the show is listed in several.
    pub copy: Option<crate::commands::play_native_versions::VersionKind>,
}

#[path = "contract_copy.rs"]
mod copy;
pub use copy::CopyServed;

#[path = "contract_kept.rs"]
mod kept;
pub use kept::KeptPlayable;

#[path = "contract_served.rs"]
mod served;

#[path = "contract_captioned.rs"]
mod captioned;
pub use captioned::{Captioned, Passed};

/// How a source fails to answer.
#[derive(Debug, Clone, thiserror::Error)]
pub enum SourceError {
    /// The source did not answer, or answered as a site that is down
    /// or refusing does. The one failure that says anything about the
    /// source's health.
    #[error("the source could not be reached: {0}")]
    Unreachable(#[source] AniError),
    /// The source answered, and does not have the show, or cannot be
    /// asked about it.
    #[error("the source does not carry the show")]
    NotCarried,
    /// The source's list answered and holds nothing under any of the
    /// show's names. Read as the show not being on the source, as
    /// [`Self::NotCarried`] is, and told apart from it because it is
    /// inferred from names where that one is read off an answer: the
    /// source keeps no fact of it and is asked again on the next
    /// look. Only a source with a list of its own says it.
    #[error("the source's list names nothing for the show")]
    NothingNamed,
    /// The source does not have the episode asked for. Said by a
    /// source that has the show, and also, without a request, by one
    /// asked by tracker number for an episode that is not the show's
    /// on its entry ([`super::Numbered::NoSuchEpisode`]): that one
    /// has not said it carries the show.
    #[error("the source does not have the episode")]
    NoSuchEpisode,
    /// The source answered and the answer settles nothing either way.
    #[error("the source's answer settles nothing")]
    Inconclusive,
}

impl SourceError {
    /// Whether the failure may count against the source's health.
    /// Only [`Self::Unreachable`] may: a source that answered "not
    /// here" answered. Whether it does is the request's
    /// ([`crate::sources::health::failure_counts`]).
    #[must_use]
    pub const fn feeds_health(&self) -> bool {
        matches!(self, Self::Unreachable(_))
    }

    /// Whether the failure says the show is not on the source:
    /// [`Self::NotCarried`], or [`Self::NothingNamed`]. Every other
    /// failure leaves that unknown.
    #[must_use]
    pub const fn denies_the_show(&self) -> bool {
        matches!(self, Self::NotCarried | Self::NothingNamed)
    }
}

/// One video source. See the module docs.
#[async_trait::async_trait]
pub trait Source: Send + Sync {
    /// What the source says about itself.
    fn descriptor(&self) -> &'static Descriptor;

    /// Where the source keeps its notes of the show's `episode` in
    /// `audio` ([`super::notes`]): numbered as the show is, unless the
    /// source numbers the show from a place of its own. `None` when the
    /// source keeps no notes of that episode.
    fn spot(&self, show: &ShowQuery, audio: Audio, episode: u32) -> Option<super::notes::Spot> {
        Some(super::notes::Spot {
            source: self.descriptor().id,
            kitsu_id: show.kitsu_id.clone(),
            audio,
            at: String::new(),
            episode,
        })
    }

    /// The length of `served`'s file in seconds, measured from its
    /// playlist: a request or two to whatever serves the stream. `None`
    /// when it cannot be read. A source that measured the file as it
    /// resolved it answers with that, asking nothing.
    async fn measure(&self, cx: &Cx, served: &Served) -> Option<f64> {
        let _ = cx;
        served.length_secs
    }

    /// Where the dub check reads the playlists and segments of the
    /// files this source serves ([`super::dub::StreamFiles`]). `None`
    /// reads nothing: a file served for a dub that says nothing of its
    /// audio then plays unjudged, as one whose check could not finish
    /// does.
    fn files(&self) -> Option<std::sync::Arc<dyn super::dub::StreamFiles>> {
        None
    }

    /// Whether the source has the show's whole episode `episode` in
    /// `audio`, asked as a play asks (one page, within `within`), or
    /// answered from what it kept: the question the check for a file
    /// that holds two episodes asks of the second
    /// ([`crate::offer::joined`]). A source that cannot say answers
    /// [`SourceError::Inconclusive`], as every source does unless it
    /// says otherwise.
    ///
    /// # Errors
    /// As [`Self::carries`].
    async fn has_episode(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
        within: std::time::Duration,
    ) -> Result<bool, SourceError> {
        let _ = (cx, show, audio, episode, within);
        Err(SourceError::Inconclusive)
    }

    /// Whether the source's site has answered since the app started.
    /// A source asked a first time gets less time to give its first
    /// answer than one already heard.
    fn heard_this_launch(&self) -> bool {
        true
    }

    /// What the source can play of `show` in `audio` from what it
    /// remembers, asking its site nothing: what a page still offers of
    /// it while it cannot be asked or does not answer. A source that
    /// remembers nothing it can play that way answers nothing, which is
    /// the default.
    fn kept_playable(&self, show: &ShowQuery, audio: Audio) -> KeptPlayable {
        let _ = (show, audio);
        KeptPlayable::default()
    }

    /// The page each server row the source's list names for `show`'s
    /// whole episode `episode` in `audio` embeds, in the source's order:
    /// what a check reads to see whose pages the source's yes stands on
    /// ([`crate::offer::embeds`]). Read from what it kept, and, with
    /// its site open to `cx`, asked of the site when nothing is kept.
    /// `None` when neither says; a source with no list of its own names
    /// none, which is the default.
    async fn embeds(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        episode: u32,
    ) -> Option<Vec<String>> {
        let _ = (cx, show, audio, episode);
        None
    }

    /// `ask` of `show`, from the first of the server rows the source's
    /// list names for the episode whose file has the subtitle language
    /// the viewer wants (`ask.captions`), every row whose page `passed`
    /// names left out: what a play asks of a source with a list of its
    /// own when the file it found lacks that language
    /// ([`crate::offer::run`]). The rows are read as [`Self::embeds`]
    /// reads them. A source with no list of its own cannot say, which
    /// is the default.
    async fn captioned(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
        passed: &crate::sources::Passed,
    ) -> Captioned {
        let _ = (cx, show, ask, passed);
        Captioned::Unknown
    }

    /// Whether the source holds the show in `audio` at all: the
    /// question a card on a list of shows is checked with.
    ///
    /// # Errors
    /// [`SourceError::Unreachable`] when the source did not answer,
    /// [`SourceError::Inconclusive`] when its answer settles nothing.
    /// A show the source cannot be asked about is
    /// [`SourceError::NotCarried`], answered without a request.
    async fn carries(&self, cx: &Cx, show: &ShowQuery, audio: Audio) -> Result<bool, SourceError>;

    /// How far the source goes for the show in `audio`, looking as
    /// far as `ceiling`, with whatever else it lists.
    ///
    /// # Errors
    /// As [`Self::carries`], and [`SourceError::NotCarried`] for a
    /// show the source does not have.
    async fn survey(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        audio: Audio,
        ceiling: Ceiling,
    ) -> Result<Survey, SourceError>;

    /// The stream of one episode, with what the checks on a file
    /// read: its length when known, its audio tracks, its subtitle
    /// languages.
    ///
    /// # Errors
    /// As [`Self::survey`], and [`SourceError::NoSuchEpisode`] when
    /// the source has the show and not the episode.
    async fn resolve(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError>;
}

#[cfg(test)]
#[path = "contract_test.rs"]
mod tests;

#[cfg(test)]
#[path = "contract_prop_test.rs"]
mod prop_tests;

#[cfg(test)]
#[path = "contract_captions_test.rs"]
mod captions_tests;
