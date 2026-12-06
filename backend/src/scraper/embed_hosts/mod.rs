//! Two video hosts — megaplay.buzz and zokoanime.video — and what
//! reading them takes: the payload a zokoanime page carries
//! ([`embed`]), the media id a megaplay page names and the sources
//! its endpoint answers ([`megaplay`], [`megaplay_sources`],
//! [`megaplay_cipher`]), the order a walk tries an episode's servers
//! in ([`servers`]) and the windows it gives them ([`windows`]), and
//! the walk itself ([`walk`]).
//!
//! Each host is read by what its own pages and endpoints answer, and
//! nothing here knows who named a server's page: hianime's client
//! hands the walk the servers its site lists for an episode, and a
//! client that addresses the hosts directly builds them itself.

pub mod embed;
pub mod megaplay;
pub mod megaplay_cipher;
pub mod megaplay_sources;
pub mod servers;
pub mod walk;
pub mod windows;

pub use embed::{decode_embed, embed_origin, is_not_found_page, EmbedPayload};
pub use megaplay::{media_id, sources_url};
pub use megaplay_sources::{lang_of_track, parse_sources};
pub use walk::HostWalk;
pub use windows::SERVER_ATTEMPT_BUDGET;

#[cfg(test)]
#[path = "megaplay_test.rs"]
mod megaplay_tests;

#[cfg(test)]
#[path = "megaplay_prop_test.rs"]
mod megaplay_prop_tests;
