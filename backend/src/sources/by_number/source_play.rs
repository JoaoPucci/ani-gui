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
            let here = place(show, entry);
            if kept::carried(&self.pool, &scope, here, now) == Some(false) {
                return Err(SourceError::NotCarried);
            }
            if notes::holds_for(&self.pool, show)
                && notes::kept_at(&self.pool, &scope, &here.named(), number).not_there(now)
            {
                return Err(SourceError::NoSuchEpisode);
            }
        }
        if cx.site == SiteAccess::Closed {
            return Err(SourceError::Inconclusive);
        }
        // The page, and the question a "no" leads to, share the budget.
        let by = tokio::time::Instant::now() + ask.budget.total;
        let answer = self
            .pages
            .resolve_by(entry, episode, ask.audio, &ask.quality, by)
            .await;
        match answer {
            Ok(Some(stream)) => {
                self.answered();
                self.seen(&scope, show, entry, number);
                Ok(Served {
                    stream,
                    length_secs: None,
                    audio_languages: Vec::new(),
                    listed: None,
                })
            }
            Ok(None) => {
                self.answered();
                notes::note_not_there_at(
                    &self.pool,
                    &scope,
                    &place(show, entry).named(),
                    number,
                    self.now(),
                );
                self.read_no(cx, show, &scope, entry, number, by).await
            }
            Err(Staged {
                stage: Stage::Page,
                error,
            }) => Err(self.failed(cx, error)),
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
        by: tokio::time::Instant,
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
                let has = self.heard(cx, self.pages.has_by(entry, first, scope.audio, by).await)?;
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
