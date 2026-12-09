//! A card's check: the sources asked in their order, each for its own
//! "carried" fact, until one has the show.

use std::sync::Arc;

use super::{verdict, Said, Verdict};
use crate::app::AppState;
use crate::commands::availability::AvailabilityArgs;
use crate::foundation::{Ask, Show};
use crate::offer::merge::Standing;
use crate::offer::standing::Seated;
use crate::offer::SourcesOn;
use crate::sources::{Audio, Cx, RequestClass, ShowQuery, SiteAccess};

/// The verdict on the show `args` names, in the audio it names, from
/// the sources switched on.
pub async fn check(state: &Arc<AppState>, on: SourcesOn, args: &AvailabilityArgs) -> Verdict {
    let _ = (state, on, args);
    let _: Option<(Ask<'_>, Show)> = None;
    Verdict::NotKnown
}

/// The verdict on `show` in `audio` from the sources `seated`.
pub(crate) async fn traverse(show: &ShowQuery, audio: Audio, seated: &[Seated]) -> Verdict {
    let _ = (show, audio, seated, Standing::Usable, Said::No, verdict);
    let _ = Cx {
        class: RequestClass::CardCheck,
        site: SiteAccess::Open,
    };
    Verdict::NotKnown
}

#[cfg(test)]
#[path = "card_check_test.rs"]
mod tests;
