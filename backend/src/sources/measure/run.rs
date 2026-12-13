//! One show of the re-measure, asked of the sources through their own
//! code.

use std::num::NonZeroU32;
use std::time::Duration;

use super::found::{self, Control, Dub, Length, Measured};
use super::kitsu::Lengths;
use super::list::Show;
use crate::cache::SqlitePool;
use crate::offer::length_check::second;
use crate::sources::dub::kept::{self, FileKey};
use crate::sources::dub::{examine_trusting, Judging};
use crate::sources::{
    Audio, Cx, EpisodeAsk, RequestClass, Served, ShowQuery, SiteAccess, Source, SourceError,
};

/// What the re-measure asks with: a viewer's ask to check again, so
/// nothing a source kept answers for its site, and the site open.
const CX: Cx = Cx {
    class: RequestClass::Recheck,
    site: SiteAccess::Open,
};

/// How long any one step may take: far past what a paced step needs,
/// so it cuts only a step that hangs.
const STEP: Duration = Duration::from_secs(300);

/// What one run asks.
pub struct Measuring<'a> {
    /// The source whose dub is trusted.
    pub subject: &'a dyn Source,
    /// The source whose dub is checked: the positive control, and the
    /// second file of the length check.
    pub control: &'a dyn Source,
    /// Kitsu.
    pub kitsu: &'a dyn Lengths,
    /// Where the sources and the dub check keep what they learn: a
    /// scratch one, so nothing kept before answers.
    pub pool: &'a SqlitePool,
}

/// What the re-measure finds of `show`.
///
/// Kitsu first: with no entry for the show, nothing else is asked. The
/// subject's sub of episode 1, then its dub, each resolved and measured
/// by the source and held to Kitsu's length; a file far from it has
/// the control's file of the same audio measured, and the length
/// check's own question settles which is right
/// ([`crate::offer::length_check::second`]). The subject's dub is then
/// judged as a checked source's is. For a show of the positive control
/// the control's dub is judged too, and, when that passes, the
/// control's sub, judged as if served for the dub: the same file on
/// both sides, which the check has to convict.
pub async fn measure(measuring: &Measuring<'_>, show: &Show) -> Measured {
    let Ok(Ok(Some(query))) = tokio::time::timeout(STEP, measuring.kitsu.show(show.mal)).await
    else {
        return Measured::unread(show.mal, &show.title, show.control);
    };
    let kitsu = query.length_minutes(1).map(NonZeroU32::get);
    let subject = measuring.subject;
    let sub = served(subject, &query, Audio::Sub).await;
    let sub_length = length(measuring, &query, kitsu, &sub, Audio::Sub).await;
    let dub = served(subject, &query, Audio::Dub).await;
    let dub_length = length(measuring, &query, kitsu, &dub, Audio::Dub).await;
    let dub = judged(measuring, subject, &query, &dub).await;
    let control = if show.control {
        Some(control(measuring, &query).await)
    } else {
        None
    };
    Measured {
        mal: show.mal,
        title: show.title.clone(),
        kitsu_read: true,
        sub_length,
        dub_length,
        dub,
        control,
    }
}

/// Episode 1 in `audio`, at the master's quality.
fn ask(audio: Audio) -> EpisodeAsk {
    EpisodeAsk {
        episode: "1".into(),
        audio,
        quality: crate::scraper::hls::MASTER.into(),
        version: None,
        captions: crate::sources::Captions::default(),
        budget: crate::sources::Budget::default(),
    }
}

/// `source`'s file of `query`'s episode 1 in `audio`.
async fn served(
    source: &dyn Source,
    query: &ShowQuery,
    audio: Audio,
) -> Result<Served, SourceError> {
    tokio::time::timeout(STEP, source.resolve(&CX, query, &ask(audio)))
        .await
        .unwrap_or(Err(SourceError::Inconclusive))
}

/// Whether `answer` says the source has nothing at the address.
const fn absent(answer: &Result<Served, SourceError>) -> bool {
    matches!(
        answer,
        Err(SourceError::NotCarried | SourceError::NoSuchEpisode)
    )
}

/// How long `source` measures `served` to be.
async fn measured(source: &dyn Source, served: &Served) -> Option<f64> {
    tokio::time::timeout(STEP, source.measure(&CX, served))
        .await
        .ok()
        .flatten()
}

/// The subject's file `answer`, of `audio`, held to Kitsu's `kitsu`
/// minutes, with the control's file of the same audio as the second
/// when it is far.
async fn length(
    measuring: &Measuring<'_>,
    query: &ShowQuery,
    kitsu: Option<u32>,
    answer: &Result<Served, SourceError>,
    audio: Audio,
) -> Length {
    if absent(answer) {
        return Length::NoFile;
    }
    let Ok(file) = answer else {
        return Length::NotRead;
    };
    // As a play does, nothing is measured with nothing to hold it to.
    let Some(kitsu) = kitsu else {
        return Length::NoKitsuLength;
    };
    let mine = measured(measuring.subject, file).await;
    if let Some(settled) = found::settled(Some(kitsu), mine) {
        return settled;
    }
    let theirs = match served(measuring.control, query, audio).await {
        Ok(other) => measured(measuring.control, &other).await,
        Err(_) => None,
    };
    found::after(second(mine, theirs, kitsu))
}

/// What the dub check finds of `answer`, `source`'s dub, judged as a
/// checked source's file is.
async fn judged(
    measuring: &Measuring<'_>,
    source: &dyn Source,
    query: &ShowQuery,
    answer: &Result<Served, SourceError>,
) -> Dub {
    if absent(answer) {
        return Dub::NoPage;
    }
    let Ok(file) = answer else {
        return Dub::Unread;
    };
    examined(measuring, source, query, file).await
}

/// [`judged`] of a file served.
async fn examined(
    measuring: &Measuring<'_>,
    source: &dyn Source,
    query: &ShowQuery,
    file: &Served,
) -> Dub {
    let ask = ask(Audio::Dub);
    let judging = Judging {
        pool: measuring.pool,
        source,
        cx: CX,
        show: query,
        ask: &ask,
        spot: None,
        now: crate::sources::facts::now(),
        reads: STEP,
    };
    let Ok(examined) = tokio::time::timeout(STEP, examine_trusting(&judging, file, false)).await
    else {
        return Dub::Unsettled;
    };
    let key = FileKey {
        source: source.descriptor().id,
        kitsu_id: &query.kitsu_id,
        episode: &ask.episode,
        file: &file.stream.url,
    };
    found::dub(&examined, kept::read(measuring.pool, &key))
}

/// What became of `query`'s show in the positive control.
async fn control(measuring: &Measuring<'_>, query: &ShowQuery) -> Control {
    let source = measuring.control;
    let dub = served(source, query, Audio::Dub).await;
    let dub = judged(measuring, source, query, &dub).await;
    if dub != Dub::Real {
        return found::control(dub, None);
    }
    let itself = match served(source, query, Audio::Sub).await {
        Ok(sub) => Some(examined(measuring, source, query, &sub).await),
        Err(_) => None,
    };
    found::control(dub, itself)
}

#[cfg(test)]
#[path = "run_test.rs"]
mod tests;
