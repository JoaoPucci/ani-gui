//! What a source serves, read for its subtitle languages, and built
//! for a test's stand-in source. Split from [`super`] for the per-file
//! complexity bar.

use super::Served;
#[cfg(test)]
use super::{ResolvedStream, SubtitleTrack};

#[cfg(test)]
impl Served {
    /// The file at `url` a test's stand-in source serves, measuring
    /// `length_secs`, with a subtitle track for each `(language, url)`
    /// of `subtitles`: built here, so a caller's tests need nothing of
    /// the resolver's to stand a source in.
    pub(crate) fn stood_in(
        url: String,
        length_secs: Option<f64>,
        subtitles: Vec<(String, String)>,
    ) -> Self {
        Self {
            stream: ResolvedStream {
                url,
                referer: None,
                subtitles: subtitles
                    .into_iter()
                    .map(|(lang, url)| SubtitleTrack {
                        lang,
                        label: String::new(),
                        default: false,
                        url,
                    })
                    .collect(),
                // A stand-in's file is read by no resolve.
                separate_audio: false,
                read_from: Default::default(),
            },
            length_secs,
            audio_languages: Vec::new(),
            listed: None,
        }
    }
}

impl Served {
    /// The languages of the subtitle tracks served with the stream,
    /// in the order they were listed, each once.
    #[must_use]
    pub fn subtitle_languages(&self) -> Vec<&str> {
        let mut languages: Vec<&str> = Vec::new();
        for track in &self.stream.subtitles {
            if !languages.contains(&track.lang.as_str()) {
                languages.push(&track.lang);
            }
        }
        languages
    }
}
