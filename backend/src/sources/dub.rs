//! Whether a file a source served for a dub holds a dub: the track rule
//! carried through every source, and the same-source check.
//!
//! A dub play's file is judged once it is served ([`judge`]):
//!
//! 1. A verdict kept for this source, episode and file answers at once
//!    ([`kept`]).
//! 2. Its master is read and asked what it declares
//!    ([`crate::scraper::audio_track::dub_declared`]), as the player
//!    reads it: a file with a track a dub play can start on plays, one
//!    whose tracks are all Japanese is no dub, and one whose tracks say
//!    no language beside none in another plays and keeps nothing.
//! 3. A file that says nothing of its audio plays at once from a
//!    source whose dub is trusted ([`crate::sources::Trusts`]), and
//!    from one whose dub is checked it is compared with the same
//!    source's sub of the episode (`compare`): a different segment
//!    layout, or a different whole segment a third of the way in, is a
//!    real dub; the same at a third and at two thirds is the sub's
//!    audio served as a dub.
//!
//! A file that is no dub is noted known-bad where the source keeps its
//! notes of the episode ([`crate::sources::notes::note_bad`]), with a
//! mark saying why ([`kept::mark_no_dub`]), and the plan moves on. A
//! file in a copy the source keeps no notes of is passed over with
//! nothing noted. A comparison that could not be finished, a read that
//! failed or ran out of time, plays and is checked again on the next
//! play: nothing is kept of it.
//!
//! What is read goes where a play's reads of the same file go. The
//! same source's sub is asked of the source itself, with the play's
//! request class and budget and [`SUB_GRACE`] past it, so a failure of
//! the source's site counts in its health by the source's own rules.
//! The playlists and segments are read through [`StreamFiles`], which
//! the source hands out ([`crate::sources::Source::files`]); a failure
//! there is nobody's health.

use std::time::Duration;

use crate::cache::SqlitePool;
use crate::commands::play_native_versions::VersionKind;
use crate::proxy::m3u8_define::Variables;
use crate::proxy::turn_wait::HostClock;
use crate::scraper::audio_track::{dub_declared, Declared};
use crate::sources::notes::Spot;
use crate::sources::{Cx, EpisodeAsk, Served, ShowQuery, Source};

#[path = "dub/compare.rs"]
mod compare;
#[path = "dub/files.rs"]
mod files;
#[path = "dub/install.rs"]
pub mod install;
#[path = "dub/kept.rs"]
pub mod kept;
#[path = "dub/sample.rs"]
pub mod sample;
#[path = "dub/sampled.rs"]
mod sampled;
pub use sampled::Sample;

pub use files::{ProxyFiles, StreamFiles};
use kept::{FileKey, Kept};

/// How long the check's reads of playlists and segments have,
/// together, all but the wait for the same source's sub: the dub's
/// master, a few small playlists and up to four segments. It is the
/// host's time: the turns the reads wait at the host's budget, behind
/// a player that spent it, are the app's and are not counted
/// ([`crate::proxy::turn_wait`]). Out of time, the file plays and is
/// checked again on its next play.
pub const READS: Duration = Duration::from_secs(10);

/// How long past its budget the source asked for its sub is left
/// before the check stops waiting, as the walk leaves a source
/// ([`crate::offer::run::GRACE`]): the source cuts itself at its budget
/// and records its site's failure by its own rules, so its word comes
/// first. The check's own cut records nothing.
pub const SUB_GRACE: Duration = Duration::from_secs(1);

/// What the same-source comparison found of a file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Verdict {
    /// The file's audio is not the sub's: a dub.
    Real,
    /// The file is the same source's sub, served as a dub.
    SameAsSub,
    /// The comparison could not say.
    Unknown,
}

/// What a play does with a file served for a dub.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Judged {
    /// It plays.
    Plays,
    /// It is no dub. `sub_served` says whether the source served its
    /// sub of the episode while the file was judged.
    NotADub {
        /// Whether the source served its sub of the episode for the
        /// comparison.
        sub_served: bool,
    },
}

/// What a file is judged with: the play's store, the source that
/// served it and what that source was asked.
pub struct Judging<'a> {
    /// Where the verdicts and notes are kept.
    pub pool: &'a SqlitePool,
    /// The source that served the file.
    pub source: &'a dyn Source,
    /// Who asks.
    pub cx: Cx,
    /// The show.
    pub show: &'a ShowQuery,
    /// What the source was asked: the dub of one episode, with its
    /// budget.
    pub ask: &'a EpisodeAsk,
    /// Where the source keeps its notes of the episode in the dub, when
    /// it keeps any.
    pub spot: Option<&'a Spot>,
    /// The present moment, in seconds since 1970-01-01.
    pub now: u64,
    /// How long the check's reads have together of the host's time,
    /// all but the wait for the sub: [`READS`] in a play, longer for
    /// the sampled check, which nobody waits on.
    pub reads: Duration,
}

/// What judging a file found: what the play does with it, and whether
/// it plays unchecked, a file that says nothing of its audio from a
/// source trusted for its dub, judged now or kept so.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Judgment {
    /// What the play does with the file.
    pub judged: Judged,
    /// Whether the file plays unchecked, on the source's trust alone:
    /// what the self-check may count, once ([`sample`],
    /// [`kept::mark_counted`]).
    pub unchecked: bool,
}

/// [`judge`], with the source's dub `trusted` or checked as the caller
/// says: a source the self-check caught on this install is checked
/// whatever its descriptor declares ([`install`]).
pub async fn judge_trusting(judging: &Judging<'_>, served: &Served, trusted: bool) -> Judgment {
    examine_trusting(judging, served, trusted).await.judgment
}

/// What judging a file found, with what its master declared.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Examined {
    /// What [`judge_trusting`] answers.
    pub judgment: Judgment,
    /// What the file's master declared of its audio, when it was read:
    /// `None` when a kept verdict answered, or the master could not be
    /// read. A file that plays as a dub because it declares a track a
    /// dub starts on ([`Declared::Yes`]) is told here from one the
    /// comparison found real ([`Declared::Silent`]).
    pub declared: Option<Declared>,
}

/// [`judge_trusting`], saying what the file's master declared: what the
/// re-measure of the trusts reads.
pub async fn examine_trusting(judging: &Judging<'_>, served: &Served, trusted: bool) -> Examined {
    let started = tokio::time::Instant::now();
    judging.trace("started", started);
    let file = judging.file(served);
    let kept = kept::read(judging.pool, &file);
    if let Some(judged) = kept_answer(kept, trusted) {
        judging.trace("answered by the verdict kept", started);
        return Examined::unread(Judgment {
            judged,
            unchecked: kept == Some(Kept::Unchecked),
        });
    }
    let Some(files) = judging.source.files() else {
        judging.trace("plays: the source hands out no files to read", started);
        return Examined::unread(Judgment::of(Judged::Plays));
    };
    let mut clock = HostClock::new(judging.reads);
    let referer = served.stream.referer.as_deref();
    let read = clock.within(files.text(&judging.cx, &served.stream.url, referer));
    let Some(Ok((text, from))) = read.await else {
        judging.trace("plays: the master was not read", started);
        return Examined::unread(Judgment::of(Judged::Plays));
    };
    let defines = defines(&text, &from);
    let text = as_read(&text, &from, &Variables::new());
    let declared = dub_declared(text.as_bytes());
    let judgment = match (declared, trusted) {
        (Declared::Yes, _) => Judgment::of(judging.kept(&file, Kept::Real)),
        (Declared::Unclear, _) => Judgment::of(Judged::Plays),
        (Declared::No, _) => Judgment::of(judging.no_dub(false)),
        (Declared::Silent, true) => Judgment {
            judged: judging.kept(&file, Kept::Unchecked),
            unchecked: true,
        },
        (Declared::Silent, false) => {
            let dub = compare::Read {
                text,
                from,
                referer,
                defines,
            };
            let copy = served.listed.as_ref().and_then(|row| row.copy);
            let read = (clock, started);
            Judgment::of(judging.compared(&*files, &dub, &file, copy, read).await)
        }
    };
    judging.trace(judged_stage(declared, judgment), started);
    crate::sources::verdicts::count_judged(judging.pool, &file, declared, trusted);
    Examined {
        judgment,
        declared: Some(declared),
    }
}

impl Examined {
    /// `judgment`, reached with no master read.
    const fn unread(judgment: Judgment) -> Self {
        Self {
            judgment,
            declared: None,
        }
    }
}

/// What a play does with `served`, a file served for a dub, its source
/// trusted or checked as its descriptor declares. See the module docs.
pub async fn judge(judging: &Judging<'_>, served: &Served) -> Judged {
    let trusted = judging
        .source
        .descriptor()
        .trusts
        .dub_same_as_sub
        .is_trusted();
    judge_trusting(judging, served, trusted).await.judged
}

/// What `kept`, the verdict kept of a file, answers for a source whose
/// dub is `trusted` or checked: `None` when the file is to be read.
const fn kept_answer(kept: Option<Kept>, trusted: bool) -> Option<Judged> {
    match kept {
        Some(Kept::Real) => Some(Judged::Plays),
        // The file was found to be the source's sub: the sub is served.
        Some(Kept::SameAsSub) => Some(Judged::NotADub { sub_served: true }),
        Some(Kept::Unchecked) if trusted => Some(Judged::Plays),
        Some(Kept::Unchecked) | None => None,
    }
}

impl Judgment {
    /// `judged`, of a file that does not play unchecked.
    const fn of(judged: Judged) -> Self {
        Self {
            judged,
            unchecked: false,
        }
    }
}

impl Judging<'_> {
    /// Where the verdict of `served`, this play's file, is kept.
    fn file<'s>(&'s self, served: &'s Served) -> FileKey<'s> {
        FileKey {
            source: self.source.descriptor().id,
            kitsu_id: &self.show.kitsu_id,
            episode: &self.ask.episode,
            file: &served.stream.url,
        }
    }

    /// Keep `found` of `file`, which plays.
    fn kept(&self, file: &FileKey<'_>, found: Kept) -> Judged {
        kept::keep(self.pool, file, found);
        Judged::Plays
    }

    /// The file holds no dub: noted known-bad where the plan reads it,
    /// with the mark saying why.
    fn no_dub(&self, sub_served: bool) -> Judged {
        if let Some(spot) = self.spot {
            crate::sources::notes::note_bad(self.pool, spot, self.now);
            kept::mark_no_dub(self.pool, spot, sub_served);
        }
        Judged::NotADub { sub_served }
    }

    /// The same-source comparison of the dub in hand, served in `copy`:
    /// the source's sub in that copy asked within the play's budget,
    /// then the reads within what is left of the host's time on the
    /// check's clock, the check `started` when `read` says. A sub
    /// served in another copy is not the one to compare with.
    async fn compared(
        &self,
        files: &dyn StreamFiles,
        dub: &compare::Read<'_>,
        file: &FileKey<'_>,
        copy: Option<VersionKind>,
        read: (HostClock, tokio::time::Instant),
    ) -> Judged {
        let (mut clock, started) = read;
        let ask = EpisodeAsk {
            audio: crate::sources::Audio::Sub,
            // The copy the dub was served in, which may not be the one
            // asked: a play naming none can be served another.
            version: copy
                .map(|kind| kind.as_str().to_string())
                .or_else(|| self.ask.version.clone()),
            ..self.ask.clone()
        };
        let asking = self.source.resolve(&self.cx, self.show, &ask);
        let cut = self.ask.budget.total + SUB_GRACE;
        let Ok(Ok(sub)) = tokio::time::timeout(cut, asking).await else {
            self.trace("plays: the sub was not served", started);
            return Judged::Plays;
        };
        if numbered_or(sub.listed.as_ref().and_then(|row| row.copy)) != numbered_or(copy) {
            self.trace("plays: the sub was served in another copy", started);
            return Judged::Plays;
        }
        self.trace("the sub served, comparing", started);
        let comparing = compare::compared(files, &self.cx, &sub, dub);
        let Some(verdict) = clock.within(comparing).await else {
            self.trace("plays: the comparison ran out of the host's time", started);
            return Judged::Plays;
        };
        match verdict {
            Verdict::Real => self.kept(file, Kept::Real),
            Verdict::SameAsSub => {
                kept::keep(self.pool, file, Kept::SameAsSub);
                self.no_dub(true)
            }
            Verdict::Unknown => Judged::Plays,
        }
    }

    /// Logs `stage` of the check, `started` how long ago, with the
    /// source, episode and class of request it was made for: whether
    /// the viewer's click or a play the app prepared judged the file,
    /// and how.
    fn trace(&self, stage: &str, started: tokio::time::Instant) {
        tracing::info!(
            source = self.source.descriptor().id.label(),
            episode = %self.ask.episode,
            class = ?self.cx.class,
            elapsed_ms = u64::try_from(started.elapsed().as_millis()).unwrap_or(u64::MAX),
            stage,
            "dub check",
        );
    }
}

/// What the check's log says of `judgment`, of a file whose master
/// declared `declared`.
const fn judged_stage(declared: Declared, judgment: Judgment) -> &'static str {
    match (declared, judgment.judged, judgment.unchecked) {
        (_, Judged::Plays, true) => "judged: plays unchecked, the source is trusted",
        (Declared::Yes, _, _) => "judged: plays, the master declares a dub",
        (Declared::Unclear, _, _) => "judged: plays, the master's tracks are unclear",
        (Declared::No, _, _) => "judged: no dub, the master declares none",
        (Declared::Silent, Judged::Plays, false) => "judged: plays",
        (Declared::Silent, Judged::NotADub { .. }, _) => "judged: no dub, the sub's audio",
    }
}

/// `copy`, a row's copy, with the standard copy and none, a show listed
/// once, read alike as the numbered copy (`None`), as
/// [`Served::copy_served`] reads them.
fn numbered_or(copy: Option<VersionKind>) -> Option<VersionKind> {
    copy.filter(|kind| *kind != VersionKind::Standard)
}

/// `text`, a playlist served from `from`, as the player reads it: its
/// variables substituted, those it imports taken from `imported`, the
/// definitions of the master that named it (none for a master, or a
/// media playlist served in a master's place).
fn as_read(text: &str, from: &str, imported: &Variables) -> String {
    url::Url::parse(from).map_or_else(
        |_| text.to_string(),
        |url| {
            let read =
                crate::proxy::m3u8::as_the_player_reads_importing(text.as_bytes(), &url, imported);
            String::from_utf8_lossy(&read).into_owned()
        },
    )
}

/// What `text`, a master served from `from`, defines for the media
/// playlists it names to import, as the player keeps it.
fn defines(text: &str, from: &str) -> Variables {
    url::Url::parse(from).map_or_else(
        |_| Variables::new(),
        |url| crate::proxy::m3u8::master_variables(text.as_bytes(), &url),
    )
}

#[cfg(test)]
#[path = "dub/dub_test.rs"]
mod tests;

#[cfg(test)]
#[path = "dub/testing.rs"]
pub(crate) mod testing;

#[cfg(test)]
#[path = "dub/compare_prop_test.rs"]
mod compare_prop_tests;
