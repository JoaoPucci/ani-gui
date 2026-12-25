//! A source a test scripts: what it answers, how long it takes, the
//! length its file measures, and a log of what it was asked.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use super::Seat;
use crate::sources::{
    Audio, Budget, Captions, Ceiling, Cx, EpisodeAsk, Filing, RequestClass, Served, ShowQuery,
    SiteAccess, Source, SourceError, SourceId, Survey,
};

/// What a scripted source answers.
#[derive(Debug, Clone)]
pub(crate) enum Answer {
    /// A file, which measures `length` seconds, with subtitles in
    /// `langs`.
    Serve {
        length: Option<f64>,
        langs: Vec<&'static str>,
    },
    /// A failure.
    Fail(SourceError),
    /// The answer, after a wait.
    After(Duration, Box<Answer>),
    /// The answer, a file served as the copy labelled so of a show
    /// listed in several.
    InCopy(&'static str, Box<Answer>),
    /// Nothing, ever.
    Hang,
}

/// A file of `length` seconds with English subtitles.
pub(crate) fn serve(length: Option<f64>) -> Answer {
    Answer::Serve {
        length,
        langs: vec!["en"],
    }
}

/// What a scripted source was asked.
#[derive(Debug, Default)]
pub(crate) struct Log {
    pub asked: Vec<(SourceId, EpisodeAsk)>,
    pub measured: Vec<SourceId>,
    /// Whether each ask allowed the source its site, in the order
    /// asked.
    pub sites: Vec<(SourceId, SiteAccess)>,
}

/// A scripted source.
pub(crate) struct Fake {
    id: SourceId,
    numbered: Answer,
    named: Option<Answer>,
    heard: bool,
    files: Option<Arc<dyn crate::sources::dub::StreamFiles>>,
    log: Arc<Mutex<Log>>,
}

impl Fake {
    pub(crate) fn new(id: SourceId, numbered: Answer, log: &Arc<Mutex<Log>>) -> Self {
        Self {
            id,
            numbered,
            named: None,
            heard: true,
            files: None,
            log: Arc::clone(log),
        }
    }

    /// What it answers an ask that names a copy.
    pub(crate) fn named(self, answer: Answer) -> Self {
        Self {
            named: Some(answer),
            ..self
        }
    }

    /// Its site has not answered since the app started.
    pub(crate) fn unheard(self) -> Self {
        Self {
            heard: false,
            ..self
        }
    }

    /// Where the dub check reads the files it serves.
    pub(crate) fn files(self, files: Arc<dyn crate::sources::dub::StreamFiles>) -> Self {
        Self {
            files: Some(files),
            ..self
        }
    }

    pub(crate) fn seat(self) -> Seat {
        Seat {
            source: Arc::new(self),
            usable: true,
            trial_due: false,
        }
    }
}

/// The stream a scripted source serves for `episode`.
pub(crate) fn url_of(id: SourceId, episode: &str) -> String {
    format!("https://{}.test/{episode}.m3u8", id.label())
}

fn answered(
    answer: Answer,
    id: SourceId,
    ask: &EpisodeAsk,
) -> std::pin::Pin<Box<dyn std::future::Future<Output = Result<Served, SourceError>> + Send>> {
    let episode = ask.episode.clone();
    Box::pin(async move {
        match answer {
            Answer::Serve { length, langs } => Ok(Served::stood_in(
                url_of(id, &episode),
                length.map(|l| -l),
                langs
                    .into_iter()
                    .map(|lang| {
                        (
                            lang.into(),
                            format!("https://{}.test/{lang}.vtt", id.label()),
                        )
                    })
                    .collect(),
            )),
            Answer::Fail(error) => Err(error),
            Answer::After(wait, then) => {
                tokio::time::sleep(wait).await;
                answered(*then, id, &EpisodeAsk { episode, ..blank() }).await
            }
            Answer::InCopy(label, then) => answered(*then, id, &EpisodeAsk { episode, ..blank() })
                .await
                .map(|served| served.in_copy(label)),
            Answer::Hang => std::future::pending().await,
        }
    })
}

fn blank() -> EpisodeAsk {
    EpisodeAsk {
        episode: String::new(),
        audio: Audio::Sub,
        quality: "best".into(),
        version: None,
        captions: Captions::default(),
        budget: Budget::default(),
    }
}

#[async_trait::async_trait]
impl Source for Fake {
    fn descriptor(&self) -> &'static crate::sources::Descriptor {
        self.id.descriptor()
    }

    fn heard_this_launch(&self) -> bool {
        self.heard
    }

    fn files(&self) -> Option<Arc<dyn crate::sources::dub::StreamFiles>> {
        self.files.clone()
    }

    async fn carries(&self, _: &Cx, _: &ShowQuery, _: Audio) -> Result<bool, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn survey(
        &self,
        _: &Cx,
        _: &ShowQuery,
        _: Audio,
        _: Ceiling,
    ) -> Result<Survey, SourceError> {
        Err(SourceError::Inconclusive)
    }

    async fn resolve(
        &self,
        cx: &Cx,
        _: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        {
            let mut log = self.log.lock().expect("the log");
            log.asked.push((self.id, ask.clone()));
            log.sites.push((self.id, cx.site));
        }
        let answer = match (&ask.version, &self.named) {
            (Some(_), Some(named)) => named.clone(),
            _ => self.numbered.clone(),
        };
        answered(answer, self.id, ask).await
    }

    /// The length scripted, kept as a negative number in the served
    /// file so that only a measure reads it.
    async fn measure(&self, _: &Cx, served: &Served) -> Option<f64> {
        self.log.lock().expect("the log").measured.push(self.id);
        served.length_secs.map(|l| -l)
    }
}

/// A show of twelve episodes on MyAnimeList entry 99, each 24 minutes
/// long by Kitsu's record.
pub(crate) fn show() -> ShowQuery {
    ShowQuery {
        kitsu_id: "7".into(),
        title: "A Show".into(),
        aliases: Vec::new(),
        mal_id: Some(99),
        episode_count: Some(12),
        year: None,
        subtype: None,
        status: Some("finished".into()),
        filing: Filing::Alone,
        episodes: (1..=12)
            .map(|number| crate::sources::EpisodeFacts {
                number,
                length_minutes: std::num::NonZeroU32::new(24),
                aired_on: None,
            })
            .collect(),
    }
}

/// The ask for `episode`, in subtitles, from a viewer who wants English.
pub(crate) fn ask(episode: &str) -> EpisodeAsk {
    EpisodeAsk {
        episode: episode.into(),
        captions: Captions {
            remembered: None,
            locale: "en".into(),
        },
        ..blank()
    }
}

pub(crate) const PLAY: Cx = Cx {
    class: RequestClass::ViewerPlay,
    site: SiteAccess::Open,
};

pub(crate) fn pool() -> crate::cache::SqlitePool {
    crate::cache::open_in_memory().expect("in-memory cache")
}

pub(crate) fn log() -> Arc<Mutex<Log>> {
    Arc::new(Mutex::new(Log::default()))
}

/// The sources asked, in order.
pub(crate) fn asked(log: &Arc<Mutex<Log>>) -> Vec<SourceId> {
    log.lock()
        .expect("the log")
        .asked
        .iter()
        .map(|(id, _)| *id)
        .collect()
}
