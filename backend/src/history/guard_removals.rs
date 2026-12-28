//! Removals through the guard: recording a show removed or the
//! history cleared, and the reads a write in flight asks of them —
//! removed, changed or overtaken since it began. Split from
//! [`super`] so each file stays inside the CRAP gate's per-file bar.

use super::{Asked, Epoch, Held};

impl Held<'_> {
    /// Record that the show `id` was removed from the history, known
    /// by each of `kitsu_ids` that no remaining row claims.
    pub fn removed_show(&mut self, id: &str, kitsu_ids: &[String]) {
        self.removals.moment += 1;
        let now = self.removals.moment;
        self.removals.shows.insert(id.to_owned(), now);
        self.removals.watched.remove(id);
        self.removals.linked.remove(id);
        self.removals.link_saved.remove(id);
        self.removals.pages.remove(id);
        for kitsu_id in kitsu_ids {
            self.removals.kitsu.insert(kitsu_id.clone(), now);
        }
    }

    /// Record that the history was cleared.
    pub fn removed_all(&mut self) {
        self.removals.moment += 1;
        self.removals.cleared = self.removals.moment;
        // The clear stands for everything removed before it.
        self.removals.shows.clear();
        self.removals.watched.clear();
        self.removals.linked.clear();
        self.removals.link_saved.clear();
        self.removals.kitsu.clear();
        self.removals.pages.clear();
    }

    /// Whether the show `id` was removed, or the history cleared,
    /// since `begun`.
    #[must_use]
    pub fn show_removed_since(&self, begun: Epoch, id: &str) -> bool {
        let removed = self.removals.shows.get(id).copied().unwrap_or(0);
        removed.max(self.removals.cleared) > begun.0
    }

    /// A ticket for a link asked now: later than every one handed out
    /// before, and the moment its removal checks start from.
    pub fn link_ticket(&mut self) -> Epoch {
        self.removals.moment += 1;
        Epoch(self.removals.moment)
    }

    /// Record that the link with `ticket` linked the show `id`'s row.
    pub fn linked(&mut self, ticket: Epoch, id: &str) {
        self.linked_at(ticket, id, crate::history::now_ms());
    }

    /// [`Self::linked`], the link saved at `at_ms` on the wall clock.
    pub fn linked_at(&mut self, ticket: Epoch, id: &str, at_ms: i64) {
        self.removals.linked.insert(id.to_owned(), ticket.0);
        self.removals.moment += 1;
        let saved = self.removals.moment;
        self.removals
            .link_saved
            .insert(id.to_owned(), (saved, at_ms));
    }

    /// Whether the show `id`'s row took a link the user saved since the
    /// watch was `asked` for: since its request began, or after the
    /// moment it was asked, which a watch tried again names from its
    /// first try ([`super::linked_after`]).
    #[must_use]
    pub fn linked_since(&self, asked: super::WatchAsked, id: &str) -> bool {
        let now = crate::history::now_ms();
        self.removals
            .link_saved
            .get(id)
            .is_some_and(|&(saved, at_ms)| {
                saved > asked.begun.0 || super::linked_after(at_ms, asked.at_ms, now)
            })
    }

    /// Whether the link with `ticket` was overtaken on the show `id`'s
    /// row: a link asked after it saved the row first.
    #[must_use]
    pub fn link_overtaken(&self, ticket: Epoch, id: &str) -> bool {
        self.removals.linked.get(id).copied().unwrap_or(0) > ticket.0
    }

    /// Whether the show `id`'s row changed since `begun`: the show was
    /// removed, or the history cleared, or another write gave the row
    /// its watch moment or Kitsu id. A watch takes `begun` just after
    /// writing its row, so its own write is not a change.
    #[must_use]
    pub fn show_changed_since(&self, begun: Epoch, id: &str) -> bool {
        self.show_removed_since(begun, id)
            || self.removals.watched.get(id).copied().unwrap_or(0) > begun.0
    }

    /// Whether what the play `asked` for would write under the show
    /// key `id` was removed since the play began: the key's own row,
    /// or — the play having resolved under another key than the row
    /// had — the show known by the page it was asked from.
    #[must_use]
    pub fn removed_since(&self, asked: Asked<'_>, id: &str) -> bool {
        self.show_removed_since(asked.begun, id)
            || asked
                .page
                .is_some_and(|page| self.kitsu_removed_since(asked.begun, page))
    }

    /// Whether what the play `asked` for would write under the show
    /// key `id` was overtaken since the play began: removed
    /// ([`Self::removed_since`]), or given a watch moment or Kitsu id
    /// by another watch ([`Self::show_changed_since`]). A request begun
    /// before a watch was recorded does not replace that watch's row.
    #[must_use]
    pub fn overtaken_since(&self, asked: Asked<'_>, id: &str) -> bool {
        self.removed_since(asked, id) || self.show_changed_since(asked.begun, id)
    }
}
