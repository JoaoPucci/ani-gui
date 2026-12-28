//! The steps a play walks, and with what access to each source's site.

use super::{Plan, Skip, Step};
use crate::sources::{Addressing, SiteAccess};

impl Plan {
    /// The steps a play walks, in order, each with whether its source
    /// may ask its site: every step asked, open, and every step a
    /// source with a list of its own was skipped for as unusable,
    /// closed. Such a source may serve from what it remembers without
    /// its site.
    pub fn walked(&self) -> impl Iterator<Item = (&Step, SiteAccess)> {
        self.steps.iter().filter_map(|step| match step.skip {
            None => Some((step, SiteAccess::Open)),
            Some(Skip::Unusable)
                if step.source.descriptor().addressing == Addressing::ByOwnListing =>
            {
                Some((step, SiteAccess::Closed))
            }
            Some(_) => None,
        })
    }

    /// The sources the plan does not ask for a note of theirs: the
    /// episode is not there, or their file of it is the wrong one.
    #[must_use]
    pub fn skipped_for_a_note(&self) -> Vec<crate::sources::SourceId> {
        self.steps
            .iter()
            .filter(|step| matches!(step.skip, Some(Skip::NotThere | Skip::KnownBad)))
            .map(|step| step.source)
            .collect()
    }

    /// [`Self::walked`], as the steps and, beside them, each one's
    /// access to its source's site.
    #[must_use]
    pub fn walked_apart(&self) -> (Vec<Step>, Vec<SiteAccess>) {
        self.walked().map(|(step, site)| (*step, site)).unzip()
    }
}
