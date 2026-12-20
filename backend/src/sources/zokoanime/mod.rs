//! zokoanime as a video source.
//!
//! zokoanime is asked directly: a show's MyAnimeList number, an
//! episode number and the audio name one page, and there is no list
//! of shows to look a show up in. So it brings numbered episodes, in
//! both audios, with the subtitles served beside the file, and nothing
//! a list would carry: no label for a recap or an extra episode, one
//! copy per number, and no show without a MyAnimeList number.
//!
//! The client that reads its pages is
//! [`crate::scraper::direct::DirectClient`], which the registry builds
//! for every request made of zokoanime
//! ([`crate::sources::registry::clients::pages_for`]).

use crate::sources::{Addressing, Brings, Descriptor, SourceId};

pub mod trusts;

/// What zokoanime says about itself.
pub static DESCRIPTOR: Descriptor = Descriptor {
    id: SourceId::Zokoanime,
    name: "zokoanime",
    sites: &["zokoanime.video"],
    addressing: Addressing::ByTrackerNumber,
    brings: Brings {
        episodes: true,
        dub: true,
        extras: false,
        versions: false,
        unmapped_shows: false,
        subtitles: true,
        guess_settle: false,
    },
    trusts: trusts::TRUSTS,
};

#[cfg(test)]
#[path = "descriptor_test.rs"]
mod tests;
