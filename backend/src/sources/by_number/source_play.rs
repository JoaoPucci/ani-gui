//! One episode's stream from a source asked by number, and how the
//! site's "no" for it is read.

use super::{at, kept_answers, place, ByNumber};
use crate::scraper::direct::{Stage, Staged};
use crate::sources::by_number::kept;
use crate::sources::facts::ShowScope;
use crate::sources::{notes, Cx, EpisodeAsk, Served, ShowQuery, SiteAccess, SourceError};

impl ByNumber {
    pub(super) async fn played(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        ask: &EpisodeAsk,
    ) -> Result<Served, SourceError> {
        // A label (an extra, a recap) or a named copy has no address
        // by number.
        let number = ask
            .number()
            .filter(|_| ask.version.is_none())
            .ok_or(SourceError::NoSuchEpisode)?;
        let (entry, episode) = at(show, number)?;
        let scope = self.scope(show, ask.audio);
        if kept_answers(cx) {
            let now = self.now();
            let carried = kept::carried(&self.pool, &scope, place(show, entry), now);
            if carried == Some(false) {
                return Err(SourceError::NotCarried);
            }
            // A note is kept by the show's episode, beside a fact of
            // whether the show is carried at its place on the entry,
            // which outlasts it. With no such fact the show has moved
            // since, and the note is of another episode of the entry.
            if carried.is_some() && notes::kept(&self.pool, &scope, number).not_there(now) {
                return Err(SourceError::NoSuchEpisode);
            }
        }
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        let answer = self
            .pages
            .resolve(entry, episode, ask.audio, &ask.quality)
            .await;
        match answer {
            Ok(Some(stream)) => {
                self.answered();
                self.seen(&scope, show, entry, number);
                Ok(Served {
                    stream,
                    length_secs: None,
                    audio_languages: Vec::new(),
                })
            }
            Ok(None) => {
                self.answered();
                notes::note_not_there(&self.pool, &scope, number, self.now());
                self.read_no(cx, show, &scope, entry, number).await
            }
            Err(Staged {
                stage: Stage::Page,
                error,
            }) => Err(self.failed(error)),
            Err(Staged {
                stage: Stage::Stream,
                error,
            }) => {
                // The site answered with a player: the stream it named
                // failed on whatever serves it, which says nothing of
                // the site.
                self.answered();
                self.seen(&scope, show, entry, number);
                tracing::debug!(
                    source = self.descriptor.id.label(),
                    %error,
                    "sources: a stream failed past the site's page"
                );
                Err(SourceError::Inconclusive)
            }
        }
    }

    /// What the site's "no" for the show's episode `number` comes to:
    /// the show not carried, or the episode alone missing. See the
    /// module docs.
    async fn read_no(
        &self,
        cx: &Cx,
        show: &ShowQuery,
        scope: &ShowScope<'_>,
        entry: u32,
        number: u32,
    ) -> Result<Served, SourceError> {
        if number == 1 {
            self.learned_first(scope, show, entry, false);
            return Err(SourceError::NotCarried);
        }
        let known = kept::carried(&self.pool, scope, place(show, entry), self.now())
            .filter(|_| kept_answers(cx));
        let carried = match known {
            Some(carried) => carried,
            None => {
                let (_, first) = at(show, 1)?;
                let has = self.heard(self.pages.has(entry, first, scope.audio).await)?;
                self.learned_first(scope, show, entry, has);
                has
            }
        };
        Err(if carried {
            SourceError::NoSuchEpisode
        } else {
            SourceError::NotCarried
        })
    }
}
